import { ChildProcess, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { YapYeti } from '../../sdk/typescript/src';
import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// An API with a simulated WhatsApp that starts again, and is asked before it connects.
const PORT = API_PORT + 5;
const API = `http://127.0.0.1:${PORT}`;
const WHATSAPP = `http://127.0.0.1:${API_PORT + 6}`;
const databaseName = `starting_${Date.now().toString(36)}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), {
  pathname: `/${databaseName}`,
  search: '?schema=evolution_api',
}).href;
const env = {
  ...apiEnv(),
  DATABASE_CONNECTION_URI: DATABASE_URI,
  SERVER_PORT: String(PORT),
  SERVER_URL: API,
  SIMULATED_WHATSAPP_PORT: String(API_PORT + 6),
  CACHE_REDIS_ENABLED: 'false',
  CACHE_LOCAL_ENABLED: 'true',
};
const name = `shop-${databaseName}`;
const number = ['346', '00000001'].join('');

let api: ChildProcess;
let apikey: string;
async function start() {
  api = spawn(process.execPath, ['--import', './test/support/simulated-whatsapp.mjs', 'dist/main.js'], {
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  await waitForHttp(`${API}/`, api, 120_000);
}
async function stop() {
  const exit = once(api, 'exit');
  api.kill('SIGTERM');
  await exit;
}
async function admin(query: string) {
  const client = new pg.Client({ connectionString: SHARED_URI });
  await client.connect();
  await client.query(query).finally(() => client.end());
}
const post = (path: string, body: unknown, key = apikey) =>
  fetch(`${API}/${path}`, {
    method: 'POST',
    headers: { apikey: key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const messagesThatLeft = async () =>
  ((await (await fetch(`${WHATSAPP}/sent`)).json()) as any[]).filter(({ tag }) => tag === 'message').length;

beforeAll(async () => {
  await admin(`CREATE DATABASE ${databaseName}`);
  const migrate = ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'];
  execFileSync('npx', migrate, { env, stdio: 'pipe' });
  await start();
  const data = { instanceName: name, integration: 'WHATSAPP-BAILEYS', qrcode: true };
  apikey = ((await (await post('instance/create', data, GLOBAL_API_KEY)).json()) as any).hash;
  const yapyeti = new YapYeti({ url: API, apiKey: apikey });
  const state = async () => (await yapyeti.instances.connectionState(name)).instance?.state;
  await vi.waitFor(async () => expect(await state()).toBe('open'), { timeout: 30_000, interval: 250 });
});
afterAll(async () => {
  if (api.exitCode === null && api.signalCode === null) await stop();
  await admin(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
});

it('a message that is asked for before WhatsApp connects leaves once, when the client repeats it', async () => {
  await stop();
  // Its settings are read before it connects: until they can be, it is loaded and has no connection.
  const lock = databaseClient(DATABASE_URI);
  await lock.connect();
  await lock.query('BEGIN; LOCK TABLE "Webhook" IN ACCESS EXCLUSIVE MODE');
  const data = { number, text: 'Hello' };
  let sending: Promise<any>;
  try {
    await start();

    await vi.waitFor(async () => {
      const refused = await post(`message/sendText/${name}`, data);
      expect(refused.status).toBe(503);
      expect(((await refused.json()) as any).response.message).toEqual([
        expect.stringContaining('is not connected yet, and nothing was done'),
        { nothingSent: true },
      ]);
      expect(refused.headers.get('retry-after')).toBe('5');
    }, 10_000);

    sending = new YapYeti({ url: API, apiKey: apikey }).messages.sendText(name, data);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await messagesThatLeft()).toBe(0);
  } finally {
    await lock.query('ROLLBACK');
    await lock.end();
  }

  expect((await sending).key?.id).toEqual(expect.any(String));
  expect(await messagesThatLeft()).toBe(1);
});
