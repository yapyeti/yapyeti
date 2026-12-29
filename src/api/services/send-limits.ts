import type { PrismaRepository } from '@api/repository/repository.service';
import { mysqlKeyIs } from '@utils/mysqlMessageKey';
import { postgresTable } from '@utils/postgresSchema';
import { areJidsSameUser, isJidBot, isLidUser, isPnUser, jidNormalizedUser, readTcToken, type WASocket } from 'baileys';

import {
  cancellableWait as wait,
  clock,
  dropLane,
  hasCaller,
  type Pace,
  paceDefaults,
  SendRefusedError,
  takeTurn,
  track,
  UNATTENDED_QUEUE_MS,
  validPace,
} from './send-pace';
import { typingNotice } from './typing-notice';

export const defaults = { perMinute: 10, perDay: 200, unknownPerDay: 3, typingMs: 3000 };
type Limits = typeof defaults & { pace?: Pace; stopNewChats?: boolean };
type Entry = { at: number; unknown: boolean };

export function validLimits(value: typeof defaults & { pace?: Partial<Pace>; stopNewChats?: boolean }) {
  const { pace, stopNewChats, ...numbers } = value ?? {};
  return (
    value &&
    Object.keys(numbers).length === Object.keys(defaults).length &&
    (!('pace' in value) || validPace(pace)) &&
    (!('stopNewChats' in value) || typeof stopNewChats === 'boolean') &&
    Object.entries({ perMinute: 60, perDay: 2000, unknownPerDay: 100, typingMs: 15000 }).every(([key, max]) => {
      const n = value[key as keyof typeof defaults];
      return Number.isInteger(n) && n >= (key === 'unknownPerDay' ? 0 : 1) && n <= max;
    })
  );
}

/** Stores the whole pace, so a later change of defaults does not alter configured instances. */
export function withFullPace(value: typeof defaults & { pace?: Partial<Pace> }): Limits {
  return value.pace ? { ...value, pace: { ...paceDefaults, ...value.pace } } : (value as Limits);
}

export async function isPaced(db: PrismaRepository, id: string) {
  const row = await db.instance.findUnique({ where: { id }, select: { sendLimits: true } });
  return !!(row?.sendLimits as Limits | null)?.pace;
}

export function warning(error: any, source: 'close' | 'send' | 'whatsapp' = 'send') {
  const code = Number(
    typeof error?.data === 'number'
      ? error.data
      : (error?.data?.code ?? error?.data?.attrs?.code ?? error?.output?.statusCode ?? error?.statusCode),
  );
  if (source === 'close' && [401, 403, 440].includes(code)) return String(code);
  if (source === 'send' && (error?.response || /^Failed to fetch stream/i.test(error?.message))) return;
  if (code === 429 && (source !== 'send' || error?.data === 429 || error?.data?.code || error?.data?.attrs?.code))
    return '429';
  const messages = [error, error?.message, error?.data?.attrs?.text, error?.output?.payload?.message];
  if (messages.some((text) => typeof text === 'string' && /^rate-overlimit$/i.test(text))) return 'rate-overlimit';
}

const DAY_MS = 86400000;

export function reserve(entries: Entry[], limits: Limits, unknown: boolean, now: number, dueAt?: number) {
  const day = entries.filter((e) => now - e.at < DAY_MS);
  const minute = day.filter((e) => now - e.at < 60000);
  const strangers = day.filter((e) => e.unknown);
  // The quota frees when the entry that fills it leaves the window.
  const refuse = (message: string, used: Entry[], max: number, windowMs: number) => {
    const oldest = used.map((e) => e.at).sort((a, b) => a - b)[used.length - max];
    return new SendRefusedError(message, (oldest ?? now) + windowMs - now);
  };
  if (day.length >= limits.perDay) throw refuse('Limite de mensagens em 24 horas', day, limits.perDay, DAY_MS);
  if (minute.length >= limits.perMinute)
    throw refuse('Limite de mensagens em 60 segundos', minute, limits.perMinute, 60000);
  if (unknown && strangers.length >= limits.unknownPerDay)
    throw refuse('Limite de mensagens sem contato prévio em 24 horas', strangers, limits.unknownPerDay, DAY_MS);
  // With the pace on, the lane of the instance already decided when this one leaves.
  if (dueAt !== undefined) return [...day, { at: dueAt, unknown }];
  const at = Math.max(now, day[day.length - 1]?.at ?? now) + limits.typingMs;
  if (at - now > 30000) throw new SendRefusedError('Fila de envio cheia', at - now - 30000);
  return [...day, { at, unknown }];
}

async function hasIncoming(db: PrismaRepository, instanceId: string, jid: string) {
  if (process.env.DATABASE_PROVIDER === 'mysql') {
    // Apart, or neither would use the index of the first. The second has none: it is only for whoever is not found.
    const rows = await db.$queryRaw<unknown[]>`
      SELECT 1 FROM Message WHERE instanceId = ${instanceId}
      AND ${mysqlKeyIs('remoteJid', jid)}
      AND JSON_EXTRACT(\`key\`, '$.fromMe') = false LIMIT 1`;
    if (rows.length > 0) return true;

    const others = await db.$queryRaw<unknown[]>`
      SELECT 1 FROM Message WHERE instanceId = ${instanceId}
      AND JSON_EXTRACT(\`key\`, '$.fromMe') = false
      AND JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.remoteJidAlt')) = ${jid} LIMIT 1`;
    return others.length > 0;
  }
  const rows = await db.$queryRaw<unknown[]>`
    SELECT 1 FROM ${postgresTable('Message')} WHERE "instanceId" = ${instanceId}
    AND "key"->'fromMe' = 'false'::jsonb
    AND ("key" #> '{remoteJid}' = to_jsonb(${jid}::text)
      OR "key" #> '{remoteJidAlt}' = to_jsonb(${jid}::text)) LIMIT 1`;
  return rows.length > 0;
}

async function aliasOf(socket: WASocket, jid: string): Promise<string | undefined> {
  const mapping = socket.signalRepository?.lidMapping;
  try {
    const alias = jid.endsWith('@lid')
      ? await mapping?.getPNForLID?.(jid)
      : jid.endsWith('@s.whatsapp.net') && (await mapping?.getLIDForPN?.(jid));
    // The mapping can answer with a device suffix, which stored chats do not have.
    const address = alias ? jidNormalizedUser(alias) : undefined;
    return address !== jid ? address : undefined;
  } catch {
    // An unavailable local mapping cannot establish prior contact.
  }
}

async function knownPeer(db: PrismaRepository, id: string, jid: string, findAlias: () => Promise<string | undefined>) {
  const known = async (peer: string) =>
    (await db.inboundPeer.findUnique({ where: { instanceId_jid: { instanceId: id, jid: peer } } })) ||
    hasIncoming(db, id, peer);
  // A channel only accepts posts from its own administrators, so it is never a stranger.
  if (jid === 'status@broadcast' || jid.endsWith('@newsletter') || (await known(jid))) return true;
  const alias = await findAlias();
  return alias ? known(alias) : false;
}

/**
 * WhatsApp limits the new chats, and nothing else, so only somebody new is held back. For WhatsApp, whoever gave this
 * account a token is not new; whoever has written to it is not either, although their token is missing.
 */
async function assertMayWriteTo(
  db: PrismaRepository,
  id: string,
  socket: WASocket,
  jid: string,
  newChatsStop: () => ReturnType<NewChatsStop>,
) {
  const isPerson = (isPnUser(jid) || isLidUser(jid)) && !isJidBot(jid);
  const { id: phone, lid } = socket.user ?? {};
  if (!isPerson || areJidsSameUser(jid, phone) || areJidsSameUser(jid, lid)) return;
  if (await knownPeer(db, id, jid, () => aliasOf(socket, jid))) return;
  if (await readTcToken(socket, jid)) return;

  const stop = await newChatsStop();
  if (stop) throw new SendRefusedError(stop.reason, stop.waitMs);
}

/** Current state of the instance. Throws when it is suspended. */
async function readState(db: PrismaRepository, id: string) {
  const row = await db.instance.findUniqueOrThrow({
    where: { id },
    select: { sendLimits: true, sendRevision: true, sendWindow: true, sendStop: true },
  });
  if (row?.sendStop) throw new Error('Envio suspenso: ' + row.sendStop);
  return { ...row, sendLimits: (row?.sendLimits ?? null) as Limits | null };
}
type State = Awaited<ReturnType<typeof readState>>;

/** Why the account cannot write to somebody new right now, when WhatsApp has said so. `mayAsk`: if it is not known, ask. */
type NewChatsStop = (mayAsk: boolean) => Promise<{ reason: string; waitMs?: number } | undefined>;

type Reservation = { isKnown: () => Promise<unknown>; first?: State; dueAt?: number };

async function reserveQuota(db: PrismaRepository, id: string, { isKnown, first, dueAt }: Reservation) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const row = (attempt === 0 && first) || (await readState(db, id));
    const limits = row.sendLimits;
    if (!limits) return;
    const window = reserve((row.sendWindow ?? []) as Entry[], limits, !(await isKnown()), clock.now(), dueAt);
    // Compare and swap before network I/O. Failed attempts also consume quota.
    const result = await db.instance.updateMany({
      where: { id, sendRevision: row.sendRevision, sendStop: null },
      data: { sendWindow: window, sendRevision: { increment: 1 } },
    });
    if (result.count) return { due: window[window.length - 1].at, typingMs: limits.typingMs };
  }
  throw new SendRefusedError('Fila de envio ocupada', 1000);
}

/** Without a caller to retry, waits for the quota, unless it is a daily one that takes too long. */
async function waitForQuota<T>(reserveOnce: () => Promise<T>): Promise<T> {
  const deadline = clock.now() + UNATTENDED_QUEUE_MS;
  for (;;) {
    try {
      return await reserveOnce();
    } catch (error) {
      const waitMs = error instanceof SendRefusedError ? error.retryAfter * 1000 : Infinity;
      if (hasCaller() || clock.now() + waitMs > deadline) throw error;
      await wait(waitMs);
    }
  }
}

/** Items of an album already counted through the album message itself. */
export function isAlbumItem(content?: Record<string, any>) {
  // Edits are built from the request body, which could carry the key to skip the quota.
  if (content?.edit) return false;
  return !!content?.albumParentKey || content?.association?.type === 'MEDIA_ALBUM';
}

/** They are about a message that is already there. */
const startsNoChat = (content?: Record<string, any>) => !!(content?.delete || content?.edit || content?.react);

/** Keeps HTTP 429 and its Retry-After. Call it first in any catch that would rewrite the error. */
export function rethrowRefusal(error: unknown) {
  if (error instanceof SendRefusedError) throw error;
}

export async function guardedSend<T>(
  db: PrismaRepository,
  id: string,
  socket: WASocket,
  jid: string,
  send: () => Promise<T>,
  stop: (reason: string) => Promise<void>,
  continuation = false,
  content?: Record<string, any>,
  newChatsStop?: NewChatsStop,
): Promise<T> {
  /** `hasWaited`: it was looked at before its turn. Something may have arrived since, and WhatsApp is not asked again. */
  const assertNewChat = async ({ sendLimits }: State, hasWaited: boolean) => {
    if (!sendLimits?.stopNewChats || !newChatsStop || startsNoChat(content)) return;
    if (hasWaited && !(await newChatsStop(false))) return;
    await assertMayWriteTo(db, id, socket, jid, () => newChatsStop(!hasWaited));
  };
  const check = async () => assertNewChat(await readState(db, id), true);

  const paced = async (pace: Pace) => {
    const alias = await aliasOf(socket, jid);
    const turn = await takeTurn({ db, instanceId: id, socket, jid, alias, content, pace });
    try {
      const isKnown = () => knownPeer(db, id, jid, async () => alias);
      await waitForQuota(() => {
        const dueAt = Math.max(turn.dueAt, clock.now() + turn.plan.totalMs);
        return turn.admit(() => reserveQuota(db, id, { isKnown, dueAt }));
      });
      await turn.act(check, (error) => !warning(error));
      return await turn.deliver(send);
    } finally {
      turn.release();
    }
  };

  const fixed = async (first: State) => {
    const isKnown = () => knownPeer(db, id, jid, () => aliasOf(socket, jid));
    let state: State | undefined = first;
    const slot = await waitForQuota(() => {
      const row = state;
      state = undefined; // Only the first attempt can use the row already read.
      return reserveQuota(db, id, { isKnown, first: row });
    });
    if (!slot) return send();
    const notice = typingNotice(socket, jid);
    try {
      await wait(Math.max(0, slot.due - clock.now() - slot.typingMs));
      await check();
      await notice.show('composing');
      await wait(Math.max(0, slot.due - clock.now()));
      await check();
      await notice.pause();
      return await send();
    } finally {
      await notice.end();
    }
  };

  return track(async () => {
    try {
      const state = await readState(db, id);
      if (!state.sendLimits?.pace) dropLane(id);
      if (continuation || !state.sendLimits) return await send();
      // Before the turn and the quota: a message that does not leave takes neither.
      await assertNewChat(state, false);
      return await (state.sendLimits.pace ? paced(state.sendLimits.pace) : fixed(state));
    } catch (error) {
      const reason = warning(error);
      if (reason) await stop(reason);
      throw error;
    }
  });
}
