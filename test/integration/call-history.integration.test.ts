import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { ChildProcess, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkPages, checkRetention } from '../fixtures/call-history';
import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// An API with simulated WhatsApp and calls, that is stopped, killed and started again.
const PORT = API_PORT + 5;
const API = `http://127.0.0.1:${PORT}`;
const VOIP_PORT = API_PORT + 7;
const databaseName = `history_${Date.now().toString(36)}`;
const uriOf = (schema: string) =>
  Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}`, search: `?schema=${schema}` }).href;
const DATABASE_URI = uriOf('evolution_api');
const person = ['346', '00000001'].join('');
const colleague = ['346', '00000003'].join('');
const recordings = mkdtempSync(join(tmpdir(), 'call-history-'));
const names = ['a', 'b'].map((letter) => `history-${letter}-${databaseName}`);
const tokens: string[] = [];

let api: ChildProcess;
const env = {
  ...apiEnv(),
  DATABASE_CONNECTION_URI: DATABASE_URI,
  SERVER_PORT: String(PORT),
  SERVER_URL: API,
  SIMULATED_WHATSAPP_PORT: String(API_PORT + 6),
  SIMULATED_VOIP_PORT: String(VOIP_PORT),
  // The sessions go to the database, which is the one that outlives the restart.
  CACHE_REDIS_ENABLED: 'false',
  CACHE_LOCAL_ENABLED: 'true',
  VOIP_RECORDINGS_DIR: recordings,
};

async function call(path: string, body: unknown, key = GLOBAL_API_KEY) {
  const headers = { apikey: key, 'content-type': 'application/json' };
  const res = await fetch(`${API}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}
async function engine(path: string, body?: unknown) {
  const init = { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) };
  return (await fetch(`http://127.0.0.1:${VOIP_PORT}/${path}`, init)).json() as any;
}
const history = async (query = {}, one = 0) => (await call(`voip/history/${names[one]}`, query, tokens[one])).body;
const connected = (one: number) =>
  vi.waitFor(
    async () => expect((await call(`voip/status/${names[one]}`, {}, tokens[one])).body.connected).toBe(true),
    { timeout: 30_000, interval: 250 },
  );

async function start() {
  const hooks = ['whatsapp', 'voip'].flatMap((name) => ['--import', `./test/support/simulated-${name}.mjs`]);
  api = spawn(process.execPath, [...hooks, 'dist/main.js'], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  await waitForHttp(`${API}/`, api, 120_000);
}
async function stop(signal: NodeJS.Signals) {
  const exit = once(api, 'exit');
  api.kill(signal);
  await exit;
}
async function admin(query: string) {
  const client = new pg.Client({ connectionString: SHARED_URI });
  await client.connect();
  await client.query(query).finally(() => client.end());
}
/** A call that the other side answered and, if it is recorded, spoke on. */
async function answered(record: boolean, ms = 0): Promise<string> {
  const placed = await call(`voip/place/${names[0]}`, { number: person, record }, tokens[0]);
  expect(placed.status).toBe(201);
  const { callId } = placed.body;
  await engine('answer', { id: callId });
  if (ms) {
    await engine('speak', { id: callId, ms });
    await vi.waitFor(async () => expect(await storedFile(callId)).toBeTruthy(), 10_000);
  }
  return callId;
}
/** The engine of the first instance. After a restart they connect in any order. */
async function ownEngine(): Promise<number> {
  await connected(0);
  const { callId } = (await call(`voip/place/${names[0]}`, { number: person }, tokens[0])).body;
  const { manager } = (await engine('calls')).find(({ id }: any) => id === callId);
  await engine('reject', { id: callId });
  return manager;
}
async function rowsOf(query: string, values: unknown[]) {
  const db = databaseClient(DATABASE_URI);
  await db.connect();
  return (await db.query(query, values).finally(() => db.end())).rows;
}
const storedFile = async (callId: string) =>
  (await rowsOf('SELECT "recordingFile" FROM "VoipCall" WHERE "callId" = $1 ORDER BY "createdAt" DESC', [callId]))[0]
    ?.recordingFile;

beforeAll(async () => {
  await admin(`CREATE DATABASE ${databaseName}`);
  const migrate = ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'];
  execFileSync('npx', migrate, { env, stdio: 'pipe' });
  await start();
  for (const [index, instanceName] of names.entries()) {
    const created = await call('instance/create', { instanceName, integration: 'WHATSAPP-BAILEYS', qrcode: true });
    tokens.push(created.body.hash);
    await connected(index);
  }
  const transferDestinations = [{ type: 'whatsapp', number: colleague }];
  const limits = { allowedDestinations: [person], transferDestinations, maxConcurrentCalls: 5 };
  expect((await call(`voip/settings/${names[0]}`, { limits })).status).toBe(200);
});

afterAll(async () => {
  if (api.exitCode === null && api.signalCode === null) await stop('SIGTERM');
  rmSync(recordings, { recursive: true, force: true });
  await admin(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
});

describe('the history of calls through the API', () => {
  it('gives ten calls by pages after a restart, with a recording that can be heard', async () => {
    const recorded = await answered(true, 300);
    await engine('hangup', { id: recorded });
    for (let i = 0; i < 4; i++) {
      const { body } = await call(`voip/place/${names[0]}`, { number: person }, tokens[0]);
      await engine('reject', { id: body.callId });
    }
    for (let i = 0; i < 3; i++) {
      await engine('ring', { manager: 0, id: `MISSED${i}`, from: `${person}@s.whatsapp.net` });
      await engine('miss', { manager: 0, id: `MISSED${i}`, from: `${person}@s.whatsapp.net` });
    }
    // Two calls: the person, and the colleague who takes it. It goes on when the server stops.
    const first = await answered(false);
    const target = { type: 'whatsapp', number: colleague };
    expect((await call(`voip/transfer/${names[0]}`, { callId: first, target }, tokens[0])).status).toBe(200);
    const leg = (await engine('calls')).find(({ peer, status }: any) => peer.startsWith(colleague) && status !== 'ended');
    await engine('answer', { id: leg.id });

    await stop('SIGTERM');
    await start();
    // The server answers before the instance is loaded.
    await connected(0);

    const found: any[] = [];
    let cursor: string | null = null;
    do {
      const page = await history({ limit: 4, ...(cursor && { cursor }) });
      expect(page.calls.length).toBeLessThanOrEqual(4);
      found.push(...page.calls);
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(found.map(({ id }) => id)).size).toBe(10);
    expect(found.map(({ createdAt }) => createdAt)).toEqual(found.map(({ createdAt }) => createdAt).sort().reverse());
    expect(found.map(({ status }) => status).sort()).toEqual([...Array(7).fill('ended'), ...Array(3).fill('missed')]);
    expect(found.every(({ peerNumber, endedAt }) => peerNumber && endedAt)).toBe(true);

    const kept = found.find(({ callId }) => callId === recorded);
    expect(kept).toMatchObject({
      direction: 'outgoing',
      peerNumber: person,
      durationMs: expect.any(Number),
      endReason: { by: 'peer', reason: 'terminate' },
      recording: { available: true, durationMs: 300 },
    });
    for (const which of [{ callId: recorded }, { id: kept.id }]) {
      const { status, body } = await call(`voip/recording/${names[0]}`, which, tokens[0]);
      expect({ status, body }).toMatchObject({ status: 200, body: { callId: recorded, durationMs: 300 } });
      expect(Buffer.from(body.base64, 'base64')).toHaveLength(44 + 9_600);
    }
    const parts = [first, leg.id].map((id) => found.find(({ callId }) => callId === id));
    expect(parts[0].transfer).toMatchObject({ target, status: 'completed', legCallId: leg.id });
    expect(parts[1]).toMatchObject({ peerNumber: colleague, transferOfId: parts[0].id });
  });

  it('gives a call that was cut by the death of the process, with what was recorded', async () => {
    await connected(0);
    const callId = await answered(true, 500);
    expect((await history({ limit: 1 })).calls[0]).toMatchObject({ callId, status: 'active' });
    // What was said is on the disk, not only on its way there.
    await vi.waitFor(async () => {
      const { statSync, readdirSync } = await import('fs');
      const files = readdirSync(recordings, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.wav'));
      expect(files.map((path) => statSync(join(recordings, path)).size)).toContain(44 + 16_000);
    }, 10_000);
    await stop('SIGKILL');
    await start();
    const [cut] = (await history({ limit: 1 })).calls;
    expect(cut).toMatchObject({ callId, status: 'interrupted', endedAt: null, durationMs: null });
    expect(cut).toMatchObject({ activeAt: expect.any(String), recording: { available: true, durationMs: 500 } });
    const { body } = await call(`voip/recording/${names[0]}`, { id: cut.id }, tokens[0]);
    expect(body.durationMs).toBe(500);
  });

  it('says how a call ended that was ringing when the process died, once', async () => {
    const from = `${person}@s.whatsapp.net`;
    await engine('ring', { manager: await ownEngine(), id: 'CUT', from });
    await vi.waitFor(async () => expect((await history({ limit: 1 })).calls[0]).toMatchObject({ callId: 'CUT', status: 'ringing' }));
    await stop('SIGKILL');
    await start();
    await connected(0);
    expect((await history({ limit: 1 })).calls[0]).toMatchObject({ callId: 'CUT', status: 'interrupted' });
    const manager = await ownEngine();
    const timestamp = Math.floor(Date.now() / 1000);
    const ofCall = async () => (await history({ limit: 5 })).calls.filter(({ callId }: any) => callId === 'CUT');
    for (let i = 0; i < 2; i++) {
      await engine('miss', { manager, id: 'CUT', from, timestamp });
      await vi.waitFor(async () => expect(await ofCall()).toMatchObject([{ status: 'missed', endReason: { reason: 'timeout' }, ownNumber: '34600000000' }]));
    }
  });

  it('takes the filters, and refuses what is not one', async () => {
    const { calls } = await history({ direction: 'incoming' });
    expect(calls).toHaveLength(4);
    const { createdAt } = calls[1];
    expect((await history({ direction: 'incoming', since: createdAt, until: createdAt })).calls).toEqual([calls[1]]);
    const wrong = [
      { limit: 101 },
      { limit: 0 },
      { direction: 'both' },
      { since: 'yesterday' },
      { until: '2026-01-01T00:00:60Z' },
      { since: '0000-01-01T00:00:00Z' },
      { cursor: '1' },
      { peer: person },
    ];
    for (const query of wrong) {
      expect((await call(`voip/history/${names[0]}`, query, tokens[0])).status, JSON.stringify(query)).toBe(400);
    }
  });

  it('is only for the key of the instance and the global one', async () => {
    const [{ id }] = (await history()).calls;
    expect((await history({}, 1)).calls).toEqual([]);
    expect((await call(`voip/history/${names[0]}`, {})).status).toBe(200);
    for (const key of [tokens[1], 'nobody', '']) {
      const refused = await call(`voip/history/${names[0]}`, {}, key);
      expect(refused.status).toBe(401);
      expect(refused).toEqual(await call(`voip/status/${names[0]}`, {}, key));
    }
    expect((await call(`voip/recording/${names[1]}`, { id }, tokens[1])).status).toBe(404);
  });

  it('is deleted with its instance, also a call in progress', async () => {
    await connected(0);
    await answered(false);
    const [{ instanceId }] = await rowsOf('SELECT "instanceId" FROM "VoipCall" WHERE "endedAt" IS NULL ORDER BY "createdAt" DESC', []);
    const headers = { apikey: GLOBAL_API_KEY };
    expect((await fetch(`${API}/instance/delete/${names[0]}`, { method: 'DELETE', headers })).status).toBe(200);
    const count = (table: string, column: string) =>
      rowsOf(`SELECT 1 FROM "${table}" WHERE "${column}" = $1`, [instanceId]).then((rows) => rows.length);
    await vi.waitFor(async () => expect(await count('Instance', 'id')).toBe(0), 20_000);
    expect(await count('VoipCall', 'instanceId')).toBe(0);

    // A new one with the same name begins without calls, and keeps its own.
    await vi.waitFor(async () => {
      const again = { instanceName: names[0], integration: 'WHATSAPP-BAILEYS', qrcode: true };
      const created = await call('instance/create', again);
      expect(created.status).toBe(201);
      tokens[0] = created.body.hash;
    }, 20_000);
    await connected(0);
    expect((await history()).calls).toEqual([]);
    expect((await call(`voip/settings/${names[0]}`, { limits: { allowedDestinations: [person] } })).status).toBe(200);
    const callId = await answered(false);
    expect((await history()).calls).toMatchObject([{ callId, status: 'active' }]);
  });
});

describe.each(['evolution_api', 'public'])('the table of the history in the schema %s', (schema) => {
  let db: PrismaClient;
  beforeAll(async () => {
    const DATABASE_CONNECTION_URI = uriOf(schema);
    const migrate = ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'];
    execFileSync('npx', migrate, { env: { ...env, DATABASE_CONNECTION_URI }, stdio: 'pipe' });
    db = new PrismaClient({ adapter: new PrismaPg(DATABASE_CONNECTION_URI, { schema }) });
    for (const id of ['a', 'b']) await db.instance.create({ data: { id, name: id } });
  });
  afterAll(() => db.$disconnect());

  it('gives the calls by pages, and only the ones of their instance', () => checkPages(db));

  it('is cleaned up by age, only for the instances it is told', async () => {
    await checkRetention(db);
  });

  it('lets the version before go on: an instance is deleted without knowing of the table', async () => {
    await db.instance.delete({ where: { id: 'b' } });
    expect(await db.voipCall.count({ where: { instanceId: 'b' } })).toBe(0);
  });
});
