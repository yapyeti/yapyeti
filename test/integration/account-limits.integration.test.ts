import { ChildProcess, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { createServer, Server } from 'http';
import { json } from 'stream/consumers';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// WhatsApp limits an account, as whoever uses the API lives it: they ask for it, the notice reaches their webhook, and
// with `stopNewChats` nothing goes to somebody new. Real API, Baileys, Postgres and Redis; simulated WhatsApp.
const PORT = API_PORT + 1;
const CONTROL_PORT = API_PORT + 2;
const HOOK_PORT = API_PORT + 3;
const API = `http://127.0.0.1:${PORT}`;
const run = Date.now().toString(36);
const databaseName = `limits_${run}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;

type Json = Record<string, any>;

const seconds = (hours: number) => Math.floor(Date.now() / 1000) + hours * 3600;
const iso = (at: number) => new Date(at * 1000).toISOString();

let api: ChildProcess;
let hook: Server;
let heard: Json[] = [];
/** Another one in each test: what is known of one does not help the next. */
let instance: string;
let instances = 0;

async function call(method: string, path: string, data?: Json, apikey = GLOBAL_API_KEY) {
  const res = await fetch(`${API}/${path.replace('*', instance)}`, {
    method,
    headers: { apikey, 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}

async function control(path: string, data?: Json) {
  const res = await fetch(`http://127.0.0.1:${CONTROL_PORT}/${path}`, {
    method: data ? 'POST' : 'GET',
    body: data && JSON.stringify(data),
  });
  return res.json() as any;
}

const mex = (data: Json) => ({
  tag: 'iq',
  attrs: { type: 'result' },
  content: [{ tag: 'result', content: JSON.stringify({ data }) }],
});
const saysRestriction = (payload: Json) =>
  control('reply', { match: '23983697327930364', node: mex({ xwa2_fetch_account_reachout_timelock: payload }) });
const saysNewChats = (payload: Json) =>
  control('reply', { match: '27910975521856601', node: mex({ xwa2_message_capping_info: payload }) });

const tells = (operation: string, data: Json) =>
  control('receive', {
    tag: 'notification',
    attrs: { from: 's.whatsapp.net', type: 'mex', id: `N${Date.now()}`, t: String(seconds(0)) },
    content: [{ tag: 'update', attrs: { op_name: operation }, content: JSON.stringify({ data }) }],
  });
const tellsRestriction = (payload: Json) =>
  tells('NotificationUserReachoutTimelockUpdate', { xwa2_notify_account_reachout_timelock: payload });

/** What was asked by `mex`, and how. */
const questions = async () =>
  ((await control('sent')) as Json[])
    .filter(({ attrs }) => attrs?.xmlns === 'w:mex')
    .map(({ attrs, content: [query] }) => ({
      ...attrs,
      id: undefined,
      query: query.attrs.query_id,
      ...JSON.parse(query.content),
    }));
const sendTo = (number: string) => call('POST', 'message/sendText/*', { number, text: 'Hello' });
const messages = async () => ((await control('sent')) as Json[]).filter(({ tag }) => tag === 'message');

beforeAll(async () => {
  hook = createServer(async (req, res) => {
    heard.push((await json(req)) as Json);
    res.end();
  }).listen(HOOK_PORT, '127.0.0.1');

  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(CONTROL_PORT),
    CACHE_REDIS_PREFIX_KEY: databaseName,
    VOIP_ENABLED: 'false',
    // The webhook of the test is in this machine.
    OUTBOUND_ALLOW_PRIVATE_NETWORK: 'true',
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  api = spawn(process.execPath, ['--import', './test/support/simulated-whatsapp.mjs', 'dist/main.js'], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitForHttp(`${API}/`, api, 120_000);
});

afterAll(async () => {
  if (api?.exitCode === null) {
    api.kill('SIGTERM');
    await once(api, 'exit');
  }
  hook?.close();
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

beforeEach(async () => {
  instances += 1;
  instance = `limits-${run}-${instances}`;
  await control('reset', {});
  await call('POST', 'instance/create', {
    instanceName: instance,
    token: `key-of-${instance}`,
    integration: 'WHATSAPP-BAILEYS',
    qrcode: true,
    webhook: { enabled: true, url: `http://127.0.0.1:${HOOK_PORT}/`, events: ['ACCOUNT_LIMITS_UPDATE'] },
  });
  await vi.waitFor(
    async () => expect((await call('GET', 'instance/connectionState/*')).body.instance?.state).toBe('open'),
    { timeout: 20_000, interval: 250 },
  );
  heard = [];
});

it('says what WhatsApp answers, asks as WhatsApp Web, and does not ask again', async () => {
  const [endsAt, renewsAt] = [seconds(48), seconds(240)];
  // Connecting asks nothing.
  expect(await questions()).toEqual([]);
  await saysRestriction({ is_active: true, time_enforcement_ends: String(endsAt), enforcement_type: 'DEFAULT' });
  await saysNewChats({
    total_quota: 30,
    used_quota: 12,
    cycle_end_timestamp: String(renewsAt),
    capping_status: 'NONE',
  });

  const { status, body } = await call('GET', 'settings/accountLimits/*');
  expect(status).toBe(200);
  expect(body).toEqual({
    restriction: {
      status: 'restricted',
      type: 'DEFAULT',
      endsAt: iso(endsAt),
      checkedAt: expect.any(String),
      reason: null,
    },
    newChats: {
      status: 'available',
      limit: 30,
      used: 12,
      left: 18,
      renewsAt: iso(renewsAt),
      checkedAt: expect.any(String),
      reason: null,
    },
  });
  expect((await call('GET', 'settings/accountLimits/*')).body).toEqual(body);

  const question = { type: 'get', to: '@s.whatsapp.net', xmlns: 'w:mex', id: undefined };
  expect(await questions()).toEqual([
    { ...question, query: '23983697327930364', variables: {} },
    { ...question, query: '27910975521856601', variables: { input: { type: 'INDIVIDUAL_NEW_CHAT_THREAD' } } },
  ]);
});

it('says that it does not know when WhatsApp answers nothing, and only to who has the key', async () => {
  const { status, body } = await call('GET', 'settings/accountLimits/*', undefined, `key-of-${instance}`);
  expect(status).toBe(200);
  expect(body).toMatchObject({
    restriction: { status: 'unknown', endsAt: null, reason: 'WhatsApp answered without saying it' },
    newChats: { status: 'unknown', limit: null, left: null, reason: 'WhatsApp answered without saying it' },
  });
  expect((await call('GET', 'settings/accountLimits/*', undefined, 'key-of-another')).status).toBe(401);
});

it('tells the webhook when WhatsApp restricts the account, when it lifts it, and what is left of the new chats', async () => {
  const endsAt = seconds(2);
  await tellsRestriction({ is_active: true, time_enforcement_ends: String(endsAt), enforcement_type: 'BIZ_QUALITY' });
  await vi.waitFor(() => expect(heard).toHaveLength(1), { timeout: 10_000 });
  expect(heard[0]).toMatchObject({
    event: 'account.limits.update',
    instance,
    data: {
      changed: 'restriction',
      restriction: { status: 'restricted', type: 'BIZ_QUALITY', endsAt: iso(endsAt) },
      newChats: { status: 'unknown', left: null },
    },
  });

  await tells('MessageCappingInfoNotification', {
    xwa2_notify_new_chat_messages_capping_info_update: {
      total_quota: 30,
      used_quota: 27,
      cycle_end_timestamp: String(seconds(240)),
      server_sent_timestamp: String(seconds(0)),
      capping_status: 'SECOND_WARNING',
    },
  });
  await vi.waitFor(() => expect(heard).toHaveLength(2), { timeout: 10_000 });
  expect(heard[1].data).toMatchObject({ changed: 'newChats', newChats: { status: 'running_out', left: 3 } });

  await tellsRestriction({ is_active: false });
  await vi.waitFor(() => expect(heard).toHaveLength(3), { timeout: 10_000 });
  expect(heard[2].data).toMatchObject({ changed: 'restriction', restriction: { status: 'none' } });
  // It was told all of it: nothing had to be asked.
  expect(await questions()).toEqual([]);
});

it('with stopNewChats, sends nothing to somebody new while the account is restricted, and the rest goes on', async () => {
  const limits = { perMinute: 60, perDay: 2000, unknownPerDay: 100, typingMs: 1 };
  const [customer, stranger] = ['34600000021', '34600000022'];
  await control('emit', {
    event: 'messages.upsert',
    data: {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: `${customer}@s.whatsapp.net`, fromMe: false, id: `IN${instances}` },
          messageTimestamp: seconds(0),
          pushName: 'Alex',
          message: { conversation: 'Hello' },
        },
      ],
    },
  });
  await saysRestriction({ is_active: true, time_enforcement_ends: String(seconds(2)), enforcement_type: 'DEFAULT' });

  // Off: it goes on as always, and WhatsApp is not asked.
  await call('POST', 'settings/sendLimits/*', limits);
  expect((await sendTo(stranger)).status).toBe(201);
  expect(await questions()).toEqual([]);

  const saved = await call('POST', 'settings/sendLimits/*', { ...limits, stopNewChats: true });
  expect(saved.body.sendLimits).toEqual({ ...limits, stopNewChats: true });
  const sentBefore = (await messages()).length;

  const refused = await sendTo(stranger);
  expect(refused.status).toBe(429);
  expect(JSON.stringify(refused.body)).toContain('WhatsApp has restricted the new chats of this account until');
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(7000);
  expect(await messages()).toHaveLength(sentBefore);

  await vi.waitFor(async () => expect((await sendTo(customer)).status).toBe(201), { timeout: 10_000, interval: 500 });
  expect((await call('GET', 'settings/sendLimits/*')).body.sendStop).toBeNull();
  // Each of the two things was asked once, for the first stranger. Whoever has written before asks nothing.
  expect((await questions()).map(({ query }) => query)).toEqual(['23983697327930364', '27910975521856601']);
});
