import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import type { PrismaRepository } from '@api/repository/repository.service';
import { Logger } from '@config/logger.config';
import { jsonPath } from '@utils/jsonPath';
import { getAudioDuration, normalizeMessageContent, type WAMessage, type WAMessageKey, type WASocket } from 'baileys';
import type { Request } from 'express';

import { typingNotice } from './typing-notice';

/** Starting point of the human pace. Every value is stored per instance inside `sendLimits.pace`. */
export const paceDefaults = {
  readMinMs: 1000,
  readMaxMs: 4000,
  charsPerSecond: 5,
  variationPct: 30,
  typingMinMs: 1500,
  typingMaxMs: 20000,
  shortMinMs: 800,
  shortMaxMs: 2500,
  gapMinMs: 1000,
  gapMaxMs: 3000,
  maxQueueMs: 30000,
};
export type Pace = typeof paceDefaults;

const RANGES: Record<keyof Pace, [number, number]> = {
  readMinMs: [100, 10000],
  readMaxMs: [100, 10000],
  charsPerSecond: [1, 50],
  variationPct: [5, 50],
  typingMinMs: [100, 30000],
  typingMaxMs: [100, 30000],
  shortMinMs: [100, 10000],
  shortMaxMs: [100, 10000],
  gapMinMs: [100, 15000],
  gapMaxMs: [100, 15000],
  maxQueueMs: [0, 120000],
};

export function validPace(value: unknown): value is Partial<Pace> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const inRange = Object.entries(value).every(([key, n]) => {
    const range = Object.keys(RANGES).includes(key) && RANGES[key as keyof Pace];
    return range && Number.isInteger(n) && n >= range[0] && n <= range[1];
  });
  const pace = { ...paceDefaults, ...value };
  // Equal ends would bring back the fixed waits this feature replaces.
  return (
    inRange &&
    pace.readMinMs < pace.readMaxMs &&
    pace.typingMinMs < pace.typingMaxMs &&
    pace.shortMinMs < pace.shortMaxMs &&
    pace.gapMinMs < pace.gapMaxMs
  );
}

/** Seam for tests: a simulated clock makes 200 sends finish in seconds. */
export const clock = {
  now: () => Date.now(),
  random: () => Math.random(),
  sleep: (ms: number, signal: AbortSignal): Promise<unknown> => sleep(ms, undefined, { signal }),
};

/** The quota or the queue is full. The API answers 429 with this many seconds in Retry-After. */
export class SendRefusedError extends Error {
  public readonly status = 429;
  public readonly error = 'Too Many Requests';
  public readonly retryAfter?: number;
  /** Without `waitMs`, nobody knows when it can be sent. */
  constructor(message: string, waitMs?: number) {
    super(message);
    if (waitMs !== undefined) this.retryAfter = Math.max(1, Math.ceil(waitMs / 1000));
  }
}

const between = (min: number, max: number) => Math.round(min + clock.random() * (max - min));

/** Clamps before applying the variation, so texts beyond the maximum do not all take the same time. */
export function vary(base: number, min: number, max: number, variationPct: number) {
  const center = Math.min(max, Math.max(min, base));
  const spread = (center * variationPct) / 100;
  return between(Math.max(min, center - spread), Math.min(max, center + spread));
}

const isChatJid = (jid?: string | null) => /@(s\.whatsapp\.net|lid|g\.us)$/.test(jid ?? '');

type Content = Record<string, any> | undefined;
export type Kind = 'text' | 'voice' | 'short' | 'silent';

/** `content` is the second argument of Baileys `sendMessage` or `relayMessage`. */
export function kindOf(jid: string, content: Content): Kind {
  if (!isChatJid(jid)) return 'silent';
  // An edit also carries `text`, so the silent kinds go first.
  const silent = ['edit', 'delete', 'react', 'pin', 'pollUpdateMessage', 'encEventResponseMessage', 'protocolMessage'];
  if (content && 'disappearingMessagesInChat' in content) return 'silent';
  if (!content || silent.some((key) => content[key])) return 'silent';
  if (typeof content.text === 'string') return 'text';
  if (content.audio && content.ptt) return 'voice';
  return 'short';
}

export type Step = { state: 'composing' | 'recording' | 'paused' | 'none'; ms: number };
export type Plan = { kind: Kind; gapMs: number; readMs: number; thinkMs: number; steps: Step[]; totalMs: number };

const PAUSE_FROM_MS = 8000;
const READING_CHARS_PER_SECOND = 40;

function typingSteps(total: number): Step[] {
  const steps: Step[] = [];
  let left = total;
  while (left > PAUSE_FROM_MS) {
    const composing = between(3000, 6000);
    const paused = between(400, 1200);
    steps.push({ state: 'composing', ms: composing }, { state: 'paused', ms: paused });
    left -= composing + paused;
  }
  return [...steps, { state: 'composing', ms: left }];
}

type Size = { length: number; audioSeconds: number; readLength: number; elapsedMs: number };

/** What is left of the reading time: it runs since the message arrived, not since the reply is ready. */
function readingLeft(readMs: number, elapsedMs: number) {
  const glance = between(200, 600);
  return Math.max(glance, readMs - Math.max(0, elapsedMs));
}

export function planSend(pace: Pace, kind: Kind, { length, audioSeconds, readLength, elapsedMs }: Size): Plan {
  const { typingMinMs, typingMaxMs, readMinMs, readMaxMs, variationPct } = pace;
  const short = () => between(pace.shortMinMs, pace.shortMaxMs);
  const typing = (ms: number) => vary(ms, typingMinMs, typingMaxMs, variationPct);
  const steps: Record<Kind, () => Step[]> = {
    text: () => typingSteps(typing((length / pace.charsPerSecond) * 1000)),
    voice: () => [{ state: 'recording', ms: typing(audioSeconds * 1000) }],
    short: () => [{ state: 'composing', ms: short() }],
    silent: () => [{ state: 'none', ms: short() }],
  };
  const plan = {
    kind,
    gapMs: between(pace.gapMinMs, pace.gapMaxMs),
    readMs: vary(readMinMs + (readLength / READING_CHARS_PER_SECOND) * 1000, readMinMs, readMaxMs, variationPct),
    // Replaces reading when nothing new arrived in the chat.
    thinkMs: short(),
    steps: steps[kind](),
  };
  const wait = kind === 'silent' ? 0 : Math.max(readingLeft(plan.readMs, elapsedMs), plan.thinkMs);
  return { ...plan, totalMs: plan.gapMs + wait + plan.steps.reduce((sum, step) => sum + step.ms, 0) };
}

async function audioSeconds(content: Content): Promise<number> {
  if (Number.isFinite(content?.seconds)) return content.seconds;
  if (!Buffer.isBuffer(content?.audio)) return 0;
  return (await getAudioDuration(content.audio).catch(() => undefined)) ?? 0;
}

// --- Incoming messages waiting to be read -----------------------------------------------------------------

type Unread = { chat: string; keys: WAMessageKey[]; length: number; at: number };
const MAX_CHATS = 2000;
const MAX_KEYS = 50;
const READ_TIMEOUT_MS = 5000;

function trim(unread: Map<string, Unread>) {
  while (unread.size > MAX_CHATS) unread.delete(unread.keys().next().value);
}

function textLength(message: WAMessage['message']) {
  const content = normalizeMessageContent(message);
  const text =
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.imageMessage?.caption ??
    content?.videoMessage?.caption ??
    content?.documentMessage?.caption;
  return text?.length ?? 0;
}

// --- One lane per instance --------------------------------------------------------------------------------

class Lane {
  public readonly unread = new Map<string, Unread>();
  public lastChat?: string;
  public lastEnd = 0;
  private tail: Promise<void> = Promise.resolve();
  private admission: Promise<unknown> = Promise.resolve();
  private queuedMs = 0;
  private places = 0;
  private busyUntil = 0;

  public get idle() {
    return this.places === 0;
  }

  private aheadMs() {
    return Math.max(0, this.busyUntil - clock.now()) + this.queuedMs;
  }

  /** One quota reservation at a time: a burst would exhaust the compare-and-swap retries. */
  public admit<T>(reserve: () => Promise<T>): Promise<T> {
    const result = this.admission.then(reserve);
    this.admission = result.catch(() => undefined);
    return result;
  }

  /** Synchronous on purpose: two requests cannot be admitted against the same estimate. */
  public enter(plannedMs: number, maxQueueMs: number) {
    const aheadMs = this.aheadMs();
    if (aheadMs > maxQueueMs) throw new SendRefusedError('Fila de envio cheia', aheadMs - maxQueueMs);

    const previous = this.tail;
    let leave: () => void;
    const mine = new Promise<void>((resolve) => (leave = resolve));
    this.tail = previous.then(() => mine);
    this.queuedMs += plannedMs;
    this.places++;

    let state: 'queued' | 'running' | 'done' = 'queued';
    const ready = async () => {
      // Sends ahead can run longer than planned, so the wait has its own deadline.
      await within(previous, maxQueueMs + 1000, () => new SendRefusedError('Fila de envio cheia', this.aheadMs()));
      state = 'running';
      this.queuedMs -= plannedMs;
      this.busyUntil = clock.now() + plannedMs;
    };
    const release = () => {
      if (state === 'done') return;
      if (state === 'queued') this.queuedMs -= plannedMs;
      else this.lastEnd = this.busyUntil = clock.now();
      state = 'done';
      this.places--;
      leave();
    };
    return { dueAt: clock.now() + aheadMs + plannedMs, ready, release };
  }
}

const logger = new Logger('SendPace');
const lanes = new Map<string, Lane>();
const shutdown = new AbortController();
let active = 0;

function laneOf(instanceId: string) {
  if (!lanes.has(instanceId)) lanes.set(instanceId, new Lane());
  return lanes.get(instanceId);
}

const caller = new AsyncLocalStorage<AbortSignal>();
let openRequests = 0;
// Nobody retries for the built-in bots or Chatwoot, so they wait instead of losing the message.
export const UNATTENDED_QUEUE_MS = 600000;

/** False for sends that do not come from an API request, such as the ones of the built-in bots. */
export const hasCaller = () => !!caller.getStore();

/**
 * Cancels the sends of a request whose caller hangs up while they wait. Otherwise a caller that times out and
 * retries delivers the message twice.
 */
export function cancelWithCaller<T>(request: Request, run: () => Promise<T>): Promise<T> {
  const hangUp = new AbortController();
  const response = request.res;
  // It can already be closed, after a slow upload: then `close` does not fire again.
  if (response?.destroyed) hangUp.abort();
  else if (response) {
    openRequests++;
    response.once('close', () => {
      openRequests--;
      if (!response.writableEnded) hangUp.abort();
    });
  }
  return caller.run(hangUp.signal, run);
}

type Ticket = { previous: Promise<void>; entered: () => void };
const ticket = new AsyncLocalStorage<Ticket>();
const lastAsked = new Map<string, Promise<void>>();

/**
 * Keeps the requests to one chat in the order they came. Preparing them takes different times: a text would
 * enter the lane before a voice note that was asked for first and is still being converted.
 */
export async function inOrder<T>(chat: string, run: () => Promise<T>): Promise<T> {
  const previous = lastAsked.get(chat) ?? Promise.resolve();
  let entered: () => void;
  const mine = new Promise<void>((resolve) => (entered = resolve));
  const last = previous.then(() => mine);
  lastAsked.set(chat, last);
  // Who hung up does not send any more, so nobody waits for them.
  caller.getStore()?.addEventListener('abort', entered, { once: true });
  void last.then(() => lastAsked.get(chat) === last && lastAsked.delete(chat));
  try {
    return await ticket.run({ previous, entered }, run);
  } finally {
    // It may have failed, or sent without the pace, and never entered the lane.
    entered();
  }
}

export const cancellation = () => {
  const signal = caller.getStore();
  return signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
};

/** Frees the memory of an instance that was deleted or no longer uses the pace. */
export function dropLane(instanceId: string) {
  if (lanes.get(instanceId)?.idle) lanes.delete(instanceId);
}

function assertRunning() {
  if (caller.getStore()?.aborted) throw new Error('Envio cancelado: quem chamou encerrou a conexão');
  assertNotStopping();
}

function assertNotStopping() {
  if (shutdown.signal.aborted) throw new Error('Envio cancelado: a API está reiniciando. A mensagem não foi enviada');
}

/** Real time, not `clock`: these are guards against something that never answers. */
async function within<T>(promise: Promise<T>, ms: number, timeout: () => Error): Promise<T> {
  const timer = new AbortController();
  const signal = AbortSignal.any([timer.signal, cancellation()]);
  const expired = sleep(ms, undefined, { signal }).then(
    () => Promise.reject(timeout()),
    () => (timer.signal.aborted ? new Promise<never>(() => undefined) : assertRunning()),
  );
  try {
    return (await Promise.race([promise, expired])) as T;
  } finally {
    timer.abort();
  }
}

async function pause(ms: number) {
  assertRunning();
  await clock.sleep(ms, cancellation()).catch(assertRunning);
  assertRunning();
}

/**
 * Cancels every wait so each caller gets an error before the process exits, and lets the messages already
 * handed to WhatsApp finish, with their response. Nothing is replayed on the next boot.
 */
export async function cancelWaitingSends(maxMs = 8000) {
  shutdown.abort();
  const deadline = Date.now() + maxMs;
  while (active + openRequests > 0 && Date.now() < deadline) await sleep(50);
}

/** Counts a guarded send until it settles, so a shutdown can wait for it. */
export async function track<T>(send: () => Promise<T>): Promise<T> {
  // Not the caller: a send without limits has no wait of ours to cancel.
  assertNotStopping();
  active++;
  try {
    return await send();
  } finally {
    active--;
  }
}

export { pause as cancellableWait };

/**
 * Remembers incoming messages per chat, so the next send can mark them as read. Does nothing until the first
 * paced send of the instance; `loadUnread` covers what arrived before.
 */
export function noteIncoming(instanceId: string, messages: WAMessage[]) {
  const unread = lanes.get(instanceId)?.unread;
  if (!unread) return;
  for (const { key, message } of messages) {
    if (key.fromMe !== false || !message || message.protocolMessage || !isChatJid(key.remoteJid)) continue;
    const addresses = [key.remoteJid, key.remoteJidAlt].filter(Boolean);
    // Both addresses of a person share one entry.
    const entry = addresses.map((jid) => unread.get(jid)).find(Boolean) ?? {
      chat: key.remoteJid,
      keys: [],
      length: 0,
      at: 0,
    };
    entry.keys = [...entry.keys, key].slice(-MAX_KEYS);
    entry.length = textLength(message);
    entry.at = clock.now();
    for (const jid of addresses) {
      unread.delete(jid);
      unread.set(jid, entry);
    }
  }
  trim(unread);
}

/** Messages of the past day that arrived after our last one, newest first. */
async function loadUnread(db: PrismaRepository, instanceId: string, addresses: string[]) {
  const rows = (await db.message.findMany({
    where: {
      instanceId,
      messageTimestamp: { gte: Math.floor(clock.now() / 1000) - 86400 },
      OR: addresses.flatMap((jid) => [
        { key: { path: jsonPath('remoteJid'), equals: jid } },
        { key: { path: jsonPath('remoteJidAlt'), equals: jid } },
      ]),
    },
    // One of the same second as our last one, but stored after it, is still unread.
    orderBy: [{ messageTimestamp: 'desc' }, { id: 'desc' }],
    take: 20,
    select: { key: true, message: true, messageTimestamp: true },
  })) as unknown as Array<Pick<WAMessage, 'key' | 'message'> & { messageTimestamp: number }>;
  const lastOwn = rows.findIndex((row) => row.key.fromMe);
  return lastOwn < 0 ? rows : rows.slice(0, lastOwn);
}

/** Entry of the chat. The database is queried once per chat, when the memory knows nothing about it. */
async function findUnread(db: PrismaRepository, instanceId: string, addresses: string[]): Promise<Unread> {
  const { unread } = laneOf(instanceId);
  const known = () => addresses.map((jid) => unread.get(jid)).find(Boolean);
  if (known()) return known();
  const rows = await loadUnread(db, instanceId, addresses).catch(() => {
    logger.warn('Unread messages lookup failed, the chat is not marked as read');
    return [];
  });
  // A message can arrive during the query, and it is newer than the stored ones.
  if (known()) return known();
  const entry = {
    chat: addresses[0],
    keys: rows.map((row) => row.key).reverse(),
    length: rows.length ? textLength(rows[0].message) : 0,
    at: rows.length ? rows[0].messageTimestamp * 1000 : 0,
  };
  for (const jid of addresses) unread.set(jid, entry);
  trim(unread);
  return entry;
}

export type PaceRequest = {
  db: PrismaRepository;
  instanceId: string;
  /** Its `sendPresenceUpdate` must type even with the pace on, unlike the one of external callers. */
  socket: WASocket;
  jid: string;
  /** Other address (LID or number) of the same person, when known. */
  alias?: string;
  content: Content;
  pace: Pace;
};

/**
 * Takes a place in the lane of the instance. Only the holder reads, types and sends, so two chats never show
 * the indicator at the same time.
 */
export async function takeTurn({ db, instanceId, socket, jid, alias, content, pace }: PaceRequest) {
  assertRunning();
  const kind = kindOf(jid, content);
  const isChat = isChatJid(jid);
  const addresses = [jid, alias].filter(Boolean);
  const pending = isChat ? await findUnread(db, instanceId, addresses) : undefined;
  const seconds = kind === 'voice' ? await audioSeconds(content) : 0;
  const plan = planSend(pace, kind, {
    length: content?.text?.length ?? 0,
    audioSeconds: seconds,
    readLength: pending?.length ?? 0,
    elapsedMs: pending?.keys.length ? clock.now() - pending.at : 0,
  });

  const lane = laneOf(instanceId);
  const maxQueueMs = hasCaller() ? pace.maxQueueMs : Math.max(UNATTENDED_QUEUE_MS, pace.maxQueueMs);
  const turn = ticket.getStore();
  if (turn)
    await within(turn.previous, maxQueueMs + 1000, () => new SendRefusedError('Fila de envio ocupada', maxQueueMs));
  const place = lane.enter(plan.totalMs, maxQueueMs);
  turn?.entered();
  const chat = pending?.chat ?? jid;

  /** Returns when the last message arrived, or nothing if there was none to read. */
  const markAsRead = async (): Promise<number | undefined> => {
    const entry = addresses.map((address) => lane.unread.get(address)).find((item) => item?.keys.length);
    if (!entry) return;
    const keys = entry.keys;
    // Keep the entry, so the database is not queried again for this chat.
    entry.keys = [];
    try {
      // Baileys can take a minute to give up, and the rest of the queue is waiting.
      await within(socket.readMessages(keys), READ_TIMEOUT_MS, () => new Error('Read receipt timed out'));
    } catch (error) {
      entry.keys = [...keys, ...entry.keys].slice(-MAX_KEYS);
      throw error;
    }
    return entry.at;
  };

  const notice = typingNotice(socket, jid);
  const release = () => {
    void notice.end();
    place.release();
  };

  /** Runs every phase before the send. `check` throws when the instance was suspended meanwhile. */
  const act = async (check: () => Promise<void>, ignoreReadError: (error: unknown) => boolean) => {
    await place.ready();
    await check();
    if (lane.lastChat && lane.lastChat !== chat) {
      const rest = lane.lastEnd + plan.gapMs - clock.now();
      if (rest > 0) await pause(rest);
      await check();
    }
    lane.lastChat = chat;
    const arrivedAt = isChat
      ? await markAsRead().catch((error) => {
          if (!ignoreReadError(error)) throw error;
          return undefined;
        })
      : undefined;
    if (kind !== 'silent')
      await pause(arrivedAt === undefined ? plan.thinkMs : readingLeft(plan.readMs, clock.now() - arrivedAt));

    try {
      for (const { state, ms } of plan.steps) {
        await check();
        if (state === 'paused') await notice.pause();
        else if (state !== 'none') await notice.show(state);
        await pause(ms);
      }
    } finally {
      // Also on cancellation: otherwise the chat keeps showing the indicator while the next one types.
      await notice.pause().catch(() => undefined);
    }
    await check();
  };

  /** Holds the lane while the message leaves, but not forever: a dead socket must not block the instance. */
  const deliver = async <T>(send: () => Promise<T>): Promise<T> => {
    assertRunning();
    const sending = send();
    const guard = new AbortController();
    void sleep(30000, undefined, { signal: guard.signal }).then(release, () => undefined);
    try {
      return await sending;
    } finally {
      guard.abort();
    }
  };

  return {
    plan,
    dueAt: place.dueAt,
    admit: <T>(reserve: () => Promise<T>) => lane.admit(reserve),
    act,
    deliver,
    release,
  };
}
