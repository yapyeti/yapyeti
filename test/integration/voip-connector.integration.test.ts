import { ChildProcess, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import pg from 'pg';
import { WebSocketServer } from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// An API with simulated WhatsApp and calls, and two real example connectors, each one for its own instance.
const PORT = API_PORT + 5;
const API = `http://127.0.0.1:${PORT}`;
const WHATSAPP_PORT = API_PORT + 6;
const VOIP_PORT = API_PORT + 7;
const suffix = Date.now().toString(36);
const databaseName = `voice_${suffix}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;
const allowed = ['346', '00000001'].join('');
const forbidden = ['346', '00000002'].join('');
const colleague = ['346', '00000003'].join('');

type Tenant = { name: string; token: string; manager: number; connector: Connector };
type Connector = { child: ChildProcess; url: string; secret: string; log: () => string };

let api: ChildProcess;
let apiLog = '';
const tenants: Tenant[] = [];
const children: ChildProcess[] = [];
const recordings = mkdtempSync(join(tmpdir(), 'voip-connector-'));

async function call(path: string, body: unknown, key = GLOBAL_API_KEY) {
  const res = await fetch(`${API}/${path}`, {
    method: 'POST',
    headers: { apikey: key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
async function engine(path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${VOIP_PORT}/${path}`, {
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
  });
  return res.json() as any;
}
const simulatedCall = async (id: string) => (await engine('calls')).find((other: any) => other.id === id);
const status = async (tenant: Tenant, callId?: string) =>
  (await call(`voip/status/${tenant.name}`, callId ? { callId } : {}, tenant.token)).body;

async function startConnector(secret: string): Promise<Connector> {
  const child = spawn(process.execPath, ['tools/voip-connector-example/connector.mjs'], {
    env: { PATH: process.env.PATH, CONNECTOR_TOKEN: secret, PORT: '0' },
  });
  children.push(child);
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  await vi.waitFor(() => expect(log).toContain('connector on port'), 10_000);
  return { child, secret, url: `ws://127.0.0.1:${/port (\d+)/.exec(log)[1]}/`, log: () => log };
}

async function createTenant(letter: string): Promise<Tenant> {
  const name = `voice-${letter}-${suffix}`;
  const created = await call('instance/create', { instanceName: name, integration: 'WHATSAPP-BAILEYS', qrcode: true });
  const tenant = { name, token: created.body.hash, manager: -1, connector: await startConnector(`secret-${letter}`) };
  await vi.waitFor(async () => expect((await status(tenant)).connected).toBe(true), { timeout: 20_000, interval: 250 });
  tenant.manager = (await engine('managers')) - 1;
  return tenant;
}

beforeAll(async () => {
  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
    SIMULATED_VOIP_PORT: String(VOIP_PORT),
    CACHE_REDIS_PREFIX_KEY: databaseName,
    LOG_LEVEL: 'ERROR,WARN,INFO,LOG',
    VOIP_CONNECTOR_ALLOWED_HOSTS: '127.0.0.1',
    VOIP_BRIDGE_CONNECT_TIMEOUT_MS: '2000',
    VOIP_RECORDINGS_DIR: recordings,
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  const hooks = ['whatsapp', 'voip'].flatMap((name) => ['--import', `./test/support/simulated-${name}.mjs`]);
  api = spawn(process.execPath, [...hooks, 'dist/main.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(api);
  api.stdout.on('data', (chunk) => (apiLog += chunk));
  api.stderr.on('data', (chunk) => (apiLog += chunk));
  await waitForHttp(`${API}/`, api, 120_000);
  tenants.push(await createTenant('a'), await createTenant('b'));
});

afterAll(async () => {
  for (const child of children) {
    // A child stopped by a signal has no exit code, and its 'exit' will not come again.
    if (child.exitCode !== null || child.signalCode !== null) continue;
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  rmSync(recordings, { recursive: true, force: true });
  const admin = new pg.Client({ connectionString: SHARED_URI });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

describe('voice connectors through the API', () => {
  it('starts closed: nobody can be called', async () => {
    const refused = await call(`voip/place/${tenants[0].name}`, { number: allowed });
    expect(refused).toMatchObject({ status: 403, body: { error: 'Forbidden' } });
    expect(refused.body.response.message).toMatch(/^allowedDestinations: /);
    expect(await engine('calls')).toEqual([]);
  });

  it('only opens the limits with the global key, and never returns the token of a connector', async () => {
    for (const { name, token, connector } of tenants) {
      const limits = { allowedDestinations: [allowed] };
      expect((await call(`voip/settings/${name}`, { limits }, token)).status).toBe(401);
      const hidden = JSON.parse(`{"__proto__":{"limits":${JSON.stringify(limits)}}}`);
      expect((await call(`voip/settings/${name}`, hidden, token)).status).toBe(401);
      expect((await call(`voip/settings/${name}`, { limits })).status).toBe(200);
      const own = { bridge: true, connector: { url: connector.url, token: connector.secret } };
      const saved = await call(`voip/settings/${name}`, own, token);
      expect(saved.status).toBe(200);
      expect(saved.body.settings.connector).toEqual({
        source: 'instance',
        url: connector.url,
        tokenSet: true,
        sharePeer: false,
      });
      expect(JSON.stringify([saved.body, await status({ name, token } as Tenant)])).not.toContain(connector.secret);
    }
  });

  it('lets the key of an instance change who can be called only once the global key allows it', async () => {
    const [{ name, token }, other] = tenants;
    const change = (body: unknown, key = token) => call(`voip/limits/${name}`, body, key);
    const place = () => call(`voip/place/${name}`, { number: forbidden }, token);
    const reasonOf = ({ body }: Awaited<ReturnType<typeof call>>) => String(body.response?.message);

    // Not allowed yet, and it cannot allow itself, neither here nor in the settings.
    const early = await change({ add: ['*'] });
    expect(early.status).toBe(403);
    expect(reasonOf(early)).toMatch(/^instanceCanChange: /);
    expect((await change({ instanceCanChange: true })).status).toBe(400);
    expect((await change(JSON.parse('{"__proto__":{"instanceCanChange":true}}'))).status).toBe(400);
    const permission = { limits: { instanceCanChange: true } };
    expect((await call(`voip/settings/${name}`, permission, token)).status).toBe(401);
    expect((await call(`voip/settings/${name}`, permission)).body.settings.limits).toMatchObject({
      instanceCanChange: true,
      instanceMaxConcurrentCalls: 1,
    });

    // The key of another account does not reach it, nor does the permission of this one count there.
    expect((await change({ add: ['*'] }, other.token)).status).toBe(401);
    expect((await call(`voip/limits/${other.name}`, { add: ['*'] }, other.token)).status).toBe(403);

    expect((await place()).status).toBe(403);
    expect((await change({ add: ['*'] })).status).toBe(200);
    const placed = await place();
    expect(placed.status).toBe(201);
    expect((await call(`voip/hangup/${name}`, { callId: placed.body.callId }, token)).status).toBe(200);
    const back = await change({ remove: ['*'] });
    expect(back.body.settings.limits.allowedDestinations).toEqual([allowed]);
    expect((await place()).status).toBe(403);

    const tooMany = await change({ maxConcurrentCalls: 2 });
    expect(tooMany.status).toBe(403);
    expect(reasonOf(tooMany)).toMatch(/^maxConcurrentCalls: /);
    expect((await change({ maxCallsPerDay: 1_000 })).status).toBe(400);

    const db = databaseClient(DATABASE_URI);
    await db.connect();
    const { rows } = await db.query(
      'SELECT v.* FROM "VoipSetting" v JOIN "Instance" i ON i.id = v."instanceId" WHERE i.name = $1',
      [name],
    );
    await db.end();
    expect(rows[0].limitsPermission).toEqual({ instanceCanChange: true, instanceMaxConcurrentCalls: 1 });
    expect(rows[0].limits).toEqual({ allowedDestinations: [allowed] });

    expect((await call(`voip/settings/${name}`, { limits: { instanceCanChange: false } })).status).toBe(200);
    expect((await change({ add: ['*'] })).status).toBe(403);
    expect(apiLog).toContain('allowedDestinations with *');
    expect(apiLog).not.toContain(forbidden);
  });

  it('refuses a connector on the internal network that the operator did not allow', async () => {
    const internal = { connector: { url: 'wss://localhost:9000/' } };
    const refused = await call(`voip/settings/${tenants[0].name}`, internal, tenants[0].token);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('internal network');
  });

  it('takes the calls of two instances to two connectors', async () => {
    const placed = [];
    for (const { name, token } of tenants) {
      const { status, body } = await call(`voip/place/${name}`, { number: allowed, bridge: true }, token);
      expect(status).toBe(201);
      placed.push(body);
    }
    for (const [index, { callId, bridge }] of placed.entries()) {
      const [own, other] = [tenants[index], tenants[1 - index]];
      expect(own.connector.log()).toContain(bridge.sessionId);
      expect(other.connector.log()).not.toContain(bridge.sessionId);
      await engine('answer', { id: callId });
      await engine('speak', { id: callId, ms: 300 });
    }
    for (const [index, { callId, bridge }] of placed.entries()) {
      // The echo of its own connector comes back into the call.
      await vi.waitFor(async () => expect((await simulatedCall(callId)).heardBytes).toBe(9_600), 10_000);
      await engine('hangup', { id: callId });
      const { log } = tenants[index].connector;
      await vi.waitFor(() => expect(log()).toContain(`[${bridge.sessionId}] ended by peer (terminate)`), 5_000);
      expect(await status(tenants[index], callId)).toMatchObject({ status: 'ended', bridge: { sentBytes: 9_600 } });
    }
  });

  /** A call that the other side has answered, on the connector of the instance. */
  async function answeredCall({ name, token }: Tenant): Promise<string> {
    const placed = await call(`voip/place/${name}`, { number: allowed, bridge: true }, token);
    expect(placed.status).toBe(201);
    await engine('answer', { id: placed.body.callId });
    return placed.body.callId;
  }
  const transferTo = ({ name, token }: Tenant, callId: string, type: string, number: string) =>
    call(`voip/transfer/${name}`, { callId, target: { type, number } }, token);
  const heardBy = async (id: string) => (await simulatedCall(id)).heardBytes;
  const speak = (id: string, ms: number) => engine('speak', { id, ms });

  it('does not transfer a call to anybody who is not in the list, which only the global key can change', async () => {
    const [tenant] = tenants;
    const callId = await answeredCall(tenant);
    const before = (await engine('calls')).length;
    const refused = await transferTo(tenant, callId, 'whatsapp', colleague);
    expect(refused).toMatchObject({ status: 403, body: { error: 'Forbidden' } });
    expect(refused.body.response.message).toMatch(/^transferDestinations: the number ending in 0003 /);
    const limits = { maxTransfersPerCaller: 10, transferDestinations: ['phone', 'whatsapp'].map((type) => ({ type, number: colleague })) };
    expect((await call(`voip/settings/${tenant.name}`, { limits }, tenant.token)).status).toBe(401);
    const everybody = { limits: { transferDestinations: [{ type: 'whatsapp', number: '*' }] } };
    expect((await call(`voip/settings/${tenant.name}`, everybody)).status).toBe(400);
    const saved = await call(`voip/settings/${tenant.name}`, { limits });
    expect(saved.body.settings.limits).toMatchObject({ allowedDestinations: [allowed], ...limits });
    expect((await transferTo(tenant, callId, 'whatsapp', forbidden)).status).toBe(403);
    expect(await engine('calls')).toHaveLength(before);
    expect((await simulatedCall(callId)).status).toBe('active');
    await engine('hangup', { id: callId });
  });

  it('transfers a call to a phone that the connector dials', async () => {
    const [tenant] = tenants;
    const asked: any[] = [];
    // A connector with a phone line where somebody always answers and says something.
    const pbx = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(pbx, 'listening');
    pbx.on('connection', (socket) =>
      socket.on('message', (data, isBinary) => {
        if (isBinary) return;
        const message = JSON.parse(data.toString());
        const { type, id } = message;
        asked.push(message);
        const say = (status: string) => socket.send(JSON.stringify({ v: 1, type: 'dial_status', id, status }));
        if (type === 'dial') ['ringing', 'answered'].forEach(say);
        if (type === 'dial_confirmed') socket.send(Buffer.alloc(120 * 32, 0x11));
      }),
    );
    try {
      const { port } = pbx.address() as { port: number };
      const connector = { url: `ws://127.0.0.1:${port}/` };
      expect((await call(`voip/settings/${tenant.name}`, { connector }, tenant.token)).status).toBe(200);
      const callId = await answeredCall(tenant);
      const { status: code, body } = await transferTo(tenant, callId, 'phone', colleague);
      expect({ code, body }).toMatchObject({ code: 200, body: { callId, status: 'accepted' } });
      await vi.waitFor(async () => expect(await heardBy(callId)).toBe(120 * 32), 10_000);
      expect(asked.find(({ type }) => type === 'dial')).toMatchObject({ id: body.transferId, number: colleague });
      expect((await status(tenant, callId)).transfer).toMatchObject({ by: 'api', status: 'completed' });
      pbx.clients.forEach((socket) => socket.send(JSON.stringify({ v: 1, type: 'hangup' })));
      await vi.waitFor(async () => expect((await simulatedCall(callId)).status).toBe('ended'), 10_000);
    } finally {
      pbx.close();
      const { url, secret: token } = tenant.connector;
      await call(`voip/settings/${tenant.name}`, { connector: { url, token } }, tenant.token);
    }
  });

  it('transfers a call to another WhatsApp, where both people hear each other', async () => {
    const [tenant] = tenants;
    const calledFor = async (callId: string) =>
      (await engine('calls')).find(({ id, peer, status }: any) => id !== callId && peer.startsWith(colleague) && status !== 'ended');
    for (const whoHangsUp of ['the person', 'the colleague']) {
      const callId = await answeredCall(tenant);
      // The first time they decline, and the person goes on with the connector, which returns their voice.
      expect((await transferTo(tenant, callId, 'whatsapp', colleague)).status).toBe(200);
      await engine('reject', { id: (await calledFor(callId)).id });
      expect((await status(tenant, callId)).transfer).toMatchObject({ status: 'failed', reason: 'declined' });
      await speak(callId, 300);
      await vi.waitFor(async () => expect(await heardBy(callId)).toBe(300 * 32), 10_000);

      expect((await transferTo(tenant, callId, 'whatsapp', colleague)).status).toBe(200);
      const { id } = await calledFor(callId);
      await engine('answer', { id });
      expect((await status(tenant, callId)).transfer).toMatchObject({ status: 'completed', legCallId: id });
      await speak(callId, 60);
      await speak(id, 180);
      await vi.waitFor(async () => {
        expect(await heardBy(id)).toBe(60 * 32);
        expect(await heardBy(callId)).toBe((300 + 180) * 32);
      }, 10_000);
      await engine('hangup', { id: whoHangsUp === 'the person' ? callId : id });
      await vi.waitFor(async () => {
        for (const one of [callId, id]) expect((await simulatedCall(one)).status, whoHangsUp).toBe('ended');
      }, 10_000);
    }
    expect((await status(tenant)).callsLastDay).toMatchObject({ transferred: 5 });
  });

  it('answers through the connector, but leaves the call ringing when the connector is down', async () => {
    const [tenant] = tenants;
    const auto = { autoAnswer: true, autoAnswerMode: 'all', autoAnswerDelayMs: 0 };
    expect((await call(`voip/settings/${tenant.name}`, auto, tenant.token)).status).toBe(200);
    const from = `${allowed}@s.whatsapp.net`;
    await engine('ring', { manager: tenant.manager, id: 'INCOMING1', from });
    await vi.waitFor(async () => expect((await simulatedCall('INCOMING1'))?.status).toBe('active'), 10_000);
    await engine('hangup', { id: 'INCOMING1' });

    tenant.connector.child.kill('SIGTERM');
    await once(tenant.connector.child, 'exit');
    await engine('ring', { manager: tenant.manager, id: 'INCOMING2', from });
    await vi.waitFor(async () => expect((await status(tenant, 'INCOMING2')).error).toContain('bridge failed'), 10_000);
    expect(await status(tenant, 'INCOMING2')).toMatchObject({ status: 'ringing' });
    expect(await simulatedCall('INCOMING2')).toBeUndefined();

    const before = (await engine('calls')).length;
    const outgoing = await call(`voip/place/${tenant.name}`, { number: allowed, bridge: true }, tenant.token);
    expect(outgoing.status).toBe(503);
    expect(await engine('calls')).toHaveLength(before);
  });

  it('refuses a destination that is not allowed, saying which limit it was', async () => {
    const [, tenant] = tenants;
    const refused = await call(`voip/place/${tenant.name}`, { number: forbidden, bridge: true }, tenant.token);
    expect(refused.status).toBe(403);
    expect(refused.body.response.message).toBe(
      'allowedDestinations: calls to the number ending in 0002 are not allowed on this instance',
    );
    expect(refused.body.response.message).not.toContain(forbidden);
  });

  it('keeps the settings and the count of the day in the database, and the secrets out of the log', async () => {
    const db = databaseClient(DATABASE_URI);
    await db.connect();
    const { rows } = await db.query('SELECT v.* FROM "VoipSetting" v JOIN "Instance" i ON i.id = v."instanceId" ORDER BY i.name');
    await db.end();
    expect(rows).toHaveLength(2);
    expect(rows[1].connector).toEqual({ url: tenants[1].connector.url, token: tenants[1].connector.secret });
    expect(rows[1].limits).toEqual({ allowedDestinations: [allowed] });
    expect(rows[1].calls).toHaveLength(1);
    expect(JSON.stringify(rows[1].config)).not.toContain(tenants[1].connector.secret);
    expect(apiLog).toContain('on its voice connector');
    for (const { connector } of tenants) expect(apiLog).not.toContain(connector.secret);
  });

  /** An outgoing call without a connector, up and recorded, with 300 ms of voice. */
  async function recordedCall({ name, token }: Tenant): Promise<string> {
    const placed = await call(`voip/place/${name}`, { number: allowed, record: true, bridge: false }, token);
    expect(placed.status).toBe(201);
    const { callId } = placed.body;
    await engine('answer', { id: callId });
    await engine('speak', { id: callId, ms: 300 });
    await vi.waitFor(() => expect(wavs(callId)).toHaveLength(1), 10_000);
    return callId;
  }
  const wavs = (callId = '') =>
    readdirSync(recordings, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.wav') && basename(path).startsWith(callId && `${callId}.`));

  it('keeps a recording, and deletes it with its instance', async () => {
    const [, tenant] = tenants;
    const callId = await recordedCall(tenant);
    await engine('hangup', { id: callId });
    await vi.waitFor(async () => {
      const recording = await call(`voip/recording/${tenant.name}`, { callId }, tenant.token);
      expect(recording).toMatchObject({ status: 200, body: { durationMs: 300 } });
    }, 10_000);
    const { callsLastDay } = await status(tenant);
    const lastDisconnect = { error: { output: { statusCode: 440 } } };
    const event = { event: 'connection.update', data: { connection: 'close', lastDisconnect } };
    await fetch(`http://127.0.0.1:${WHATSAPP_PORT}/emit`, { method: 'POST', body: JSON.stringify(event) });
    const refused = await call(`voip/place/${tenant.name}`, { number: allowed }, tenant.token);
    expect(refused).toMatchObject({ status: 400, body: { response: { message: [expect.stringContaining('connected')] } } });
    expect(await status(tenant)).toMatchObject({ connected: false, callsLastDay });

    const gone = await fetch(`${API}/instance/delete/${tenant.name}`, { method: 'DELETE', headers: { apikey: GLOBAL_API_KEY } });
    expect(gone.status).toBe(200);
    await vi.waitFor(() => expect(readdirSync(recordings)).toEqual([]), 10_000);
  });

  it('saves the recording of a call in progress when the server is told to stop', async () => {
    const callId = await recordedCall(tenants[0]);
    const exit = once(api, 'exit');
    api.kill('SIGTERM');
    await exit;
    const [path] = wavs(callId);
    const wav = readFileSync(join(recordings, path));
    expect(wav.readUInt32LE(40)).toBe(9_600);
    expect(wav.length).toBe(44 + 9_600);
  });
});
