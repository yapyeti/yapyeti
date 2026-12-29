import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connector } from '../../tools/crm-connector/src/connector.mjs';
import { readSettings } from '../../tools/crm-connector/src/settings.mjs';
import { startHubSpot } from './fake-hubspot';
import { startTwenty } from './fake-twenty';

/** The CRM connector with a YapYeti that is a list, a CRM of its own and a clock that only moves when it is told. */

export const INSTANCE = 'support';
export const OWN = '34600000001';
export const CRM_KEY = 'pat-eu1-key-only-for-tests';
/** As the ones of Twenty, which are a JWT with the workspace inside. The signature is not one. */
export const WORKSPACE = '20202020-1c25-4d02-bf25-6aeccf7ea419';
export const twentyKeyOf = (workspaceId: string) =>
  [{ alg: 'HS256', typ: 'JWT' }, { sub: workspaceId, type: 'API_KEY', workspaceId }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .concat('signature-only-for-tests')
    .join('.');
export const TWENTY_KEY = twentyKeyOf(WORKSPACE);
export const START = Date.parse('2026-03-10T09:00:00Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const settingsFor = (more: Record<string, string> = {}) => ({
  YAPYETI_URL: 'https://whatsapp.example.com',
  YAPYETI_INSTANCE: INSTANCE,
  YAPYETI_API_KEY: 'instance-key-only-for-tests',
  CONNECTOR_TOKEN: 'connector-token-only-for-tests',
  HUBSPOT_ACCESS_TOKEN: CRM_KEY,
  ...more,
});

type Message = { at: number; phone?: string; lid?: string; text?: string; fromMe?: boolean; [field: string]: unknown };

/** What the connector asks of YapYeti, answered as `chats.findMessages` and `calls.history` do. */
export class ListedYapYeti {
  readonly rows: any[] = [];
  readonly callRows: any[] = [];
  readonly asked: any[] = [];
  /** It throws what this gives. */
  trouble?: () => Error | undefined;
  ownerJid = `${OWN}:3@s.whatsapp.net`;
  private lastId = 0;

  /** A message as it is in the database. Without `phone`, WhatsApp only gave the LID. */
  add({ at, phone, lid, text = 'Hello', fromMe = false, ...more }: Message) {
    const [main, other] = [lid && `${lid}@lid`, phone && `${phone}@s.whatsapp.net`].filter(Boolean);
    const row = {
      id: `row-${++this.lastId}`,
      key: { id: `MSG${this.lastId}`, fromMe, remoteJid: main, ...(other && { remoteJidAlt: other }) },
      pushName: fromMe ? 'Você' : 'Ana',
      messageType: 'conversation',
      message: { conversation: text },
      messageTimestamp: Math.floor(at / 1000),
      contextInfo: null as any,
      MessageUpdate: [] as any[],
      ...more,
    };
    this.rows.push(row);
    return row;
  }

  addCall({ at, phone, lasts = 0, ...more }: { at: number; phone: string; lasts?: number; [field: string]: unknown }) {
    const isOver = more.status === undefined || more.endedAt !== undefined || more.status !== 'ringing';
    const row = {
      id: `call-${++this.lastId}`,
      callId: 'repeated',
      direction: 'incoming',
      peer: `${phone}@s.whatsapp.net`,
      peerNumber: phone,
      ownNumber: OWN,
      status: lasts ? 'ended' : 'missed',
      createdAt: new Date(at).toISOString(),
      activeAt: lasts ? new Date(at).toISOString() : null,
      endedAt: isOver ? new Date(at + lasts).toISOString() : null,
      durationMs: lasts,
      transferOfId: null as string | null,
      ...more,
    };
    this.callRows.push(row);
    return row;
  }

  private answer<T>(give: () => T): Promise<T> {
    const error = this.trouble?.();
    return error ? Promise.reject(error) : Promise.resolve(structuredClone(give()));
  }

  readonly instances = {
    fetchInstances: () => this.answer(() => [{ name: INSTANCE, ownerJid: this.ownerJid }]),
  };

  readonly chats = {
    findMessages: (_instance: string, { where, page, offset }: any) => {
      const { gte, lte } = where.messageTimestamp;
      this.asked.push({ gte, lte, page });
      // Without both of them the real one gives everything.
      if (!gte || !lte) throw new Error('Both dates are needed');
      const [from, to] = [gte, lte].map((date) => Math.floor(Date.parse(date) / 1000));
      const found = this.rows
        .filter(({ messageTimestamp: at }) => at >= from && at <= to)
        .sort((a, b) => b.messageTimestamp - a.messageTimestamp || (a.id < b.id ? 1 : -1));
      const records = found.slice((page - 1) * offset, page * offset);
      const pages = Math.ceil(found.length / offset);
      return this.answer(() => ({ messages: { total: found.length, pages, currentPage: page, records } }));
    },
  };

  readonly calls = {
    history: (_instance: string, { since, until, limit, cursor }: any) => {
      const found = this.callRows
        .filter(({ createdAt }) => createdAt >= since && createdAt <= until)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      const start = Number(cursor ?? 0);
      const nextCursor = start + limit < found.length ? String(start + limit) : null;
      return this.answer(() => ({ calls: found.slice(start, start + limit), nextCursor }));
    },
  };
}

type Options = { env?: Record<string, string>; searchLagMs?: number; adapter?: any; yapyeti?: ListedYapYeti };

/** A clock that only moves when it is told, or when the connector waits. */
function startClock() {
  let now = START;
  return { now: () => now, pass: (ms: number) => void (now += ms) };
}

export async function startWorld({ env = {}, searchLagMs = 0, ...options }: Options = {}) {
  const clock = startClock();
  const hubspot = await startHubSpot(CRM_KEY, { now: clock.now, searchLagMs });
  const own = { HUBSPOT_URL: hubspot.url, OUTBOUND_ALLOWED_HOSTS: hubspot.host };
  const world = await openWorld({ ...options, clock, env: { ...own, ...env }, stopCrm: hubspot.stop });
  return Object.assign(world, { hubspot });
}

/** The same with Twenty. `readLagMs`: what it takes to find what was just written. */
export async function startTwentyWorld({
  env = {},
  readLagMs = 0,
  ...options
}: Omit<Options, 'searchLagMs'> & { readLagMs?: number } = {}) {
  const clock = startClock();
  const twenty = await startTwenty(TWENTY_KEY, { now: clock.now, readLagMs });
  const address = { TWENTY_URL: twenty.url, OUTBOUND_ALLOWED_HOSTS: twenty.host };
  const own = { CRM: 'twenty', TWENTY_API_KEY: TWENTY_KEY, ...address };
  const world = await openWorld({ ...options, clock, env: { ...own, ...env }, stopCrm: twenty.stop });
  return Object.assign(world, { twenty });
}

type Parts = Options & { clock: ReturnType<typeof startClock>; stopCrm: () => Promise<void> };

async function openWorld({ env, adapter, yapyeti = new ListedYapYeti(), clock, stopCrm }: Parts) {
  const logs: string[] = [];
  const folder = mkdtempSync(join(tmpdir(), 'yy-crm-test-'));

  const connect = async (more: Record<string, string> = {}) => {
    const own = { LOG_SINCE: '2026-03-10', DATABASE_FILE: join(folder, 'crm.db') };
    const settings = await readSettings(settingsFor({ ...own, ...env, ...more }));
    const parts = { now: clock.now, sleep: async (ms: number) => clock.pass(Math.round(ms)) };
    return new Connector({
      settings,
      yapyeti,
      adapter: adapter ?? settings.createAdapter(parts),
      log: (line: string) => logs.push(line),
      ...parts,
    });
  };

  const world = {
    yapyeti,
    logs,
    connector: await connect(),
    now: clock.now,
    /** Lets this time pass with the connector off. */
    pass: clock.pass,
    /** Reads what there is and writes all that can be written now. */
    async work() {
      await world.connector.read();
      while (await world.connector.writer.step());
    },
    /** The time passes with the connector working, minute by minute or so. */
    async live(ms: number, step = MINUTE) {
      for (const end = clock.now() + ms; clock.now() < end; ) {
        clock.pass(Math.min(step, end - clock.now()));
        await world.work();
      }
    },
    /** As if the process had ended: only what is on the disk is left. */
    async restart(more?: Record<string, string>) {
      world.connector.store.close();
      world.connector = await connect(more);
    },
    async stop() {
      if (world.connector.store.db.isOpen) world.connector.store.close();
      rmSync(folder, { recursive: true });
      await stopCrm();
    },
  };
  return world;
}

export type World = Awaited<ReturnType<typeof startWorld>>;
export type TwentyWorld = Awaited<ReturnType<typeof startTwentyWorld>>;
