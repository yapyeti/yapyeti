import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { uniqueSuffix } from './client';
import { API_PORT, databaseClient, DATABASE_URI as SHARED_URI, GLOBAL_API_KEY, WEBHOOK_TEST_SECRET } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// Its own API, without S3 as most installations, and its own database, which these tests break for a moment.
const PORT = API_PORT + 7;
const API = `http://127.0.0.1:${PORT}`;
const suffix = uniqueSuffix();
const databaseName = `official_${suffix}`;
const uri = new URL(SHARED_URI);
uri.pathname = `/${databaseName}`;
const DATABASE_URI = uri.toString();
const db = databaseClient(DATABASE_URI);

const from = ['346', '00000001'].join('');
const remoteJid = `${from}@s.whatsapp.net`;
let api: ChildProcess;

async function call(method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}
const admin = (method: string, path: string, body?: object) => call(method, path, body, { apikey: GLOBAL_API_KEY });
const signed = (body: object) =>
  call('POST', '/webhook/meta', body, {
    'x-hub-signature-256': `sha256=${createHmac('sha256', WEBHOOK_TEST_SECRET).update(JSON.stringify(body)).digest('hex')}`,
  });
const stored = async (instance: string) =>
  (
    await db.query(
      `SELECT m."messageType" AS type, m.key->>'id' AS id FROM "Message" m
       JOIN "Instance" i ON i.id = m."instanceId" WHERE i.name = $1 ORDER BY 2`,
      [instance],
    )
  ).rows;

async function create(instanceName: string, integration: string, number: string) {
  const res = await admin('POST', '/instance/create', { instanceName, integration, number, token: `token-${number}` });
  if (res.status !== 201) throw new Error(`${instanceName}: ${res.status} ${res.text}`);
}

/** A photo, two contacts and a text, in the same delivery. */
function batch(number: string, prefix: string) {
  const message = (id: string, type: string, content: unknown) => ({
    id: `${prefix}-${id}`,
    from,
    type,
    timestamp: '1700000000',
    [type]: content,
  });
  const cards = ['Ana', 'Luz'].map((name) => ({ name: { formatted_name: name }, phones: [{ phone: '1' }] }));
  const value = {
    metadata: { phone_number_id: number },
    contacts: [{ wa_id: from, profile: { name: 'Eva' } }],
    messages: [
      message('1', 'image', { id: 'media-1', mime_type: 'image/jpeg' }),
      message('2', 'contacts', cards),
      message('3', 'text', { body: 'hola' }),
    ],
  };
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value }] }] };
}
const three = (prefix: string) => [
  { id: `${prefix}-1`, type: 'imageMessage' },
  { id: `${prefix}-2`, type: 'contactsArrayMessage' },
  { id: `${prefix}-3`, type: 'conversation' },
];

beforeAll(async () => {
  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    S3_ENABLED: 'false',
    CACHE_REDIS_ENABLED: 'false',
    CACHE_LOCAL_ENABLED: 'true',
    VOIP_ENABLED: 'false',
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  api = spawn(process.execPath, ['dist/main.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  await waitForHttp(`${API}/`, api, 120_000);
  await db.connect();
  await create('meta', 'WHATSAPP-BUSINESS', '101');
  for (const [index, name] of ['evo-a', 'evo-b', 'evo-c'].entries()) await create(name, 'EVOLUTION', `20${index}`);
});

afterAll(async () => {
  await db.end();
  if (api?.exitCode === null) {
    api.kill('SIGTERM');
    await once(api, 'exit');
  }
  const server = databaseClient(SHARED_URI);
  await server.connect();
  await server.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await server.end();
});

describe('a batch of Meta without S3', () => {
  it('leaves its three messages stored, and the same batch again adds none', async () => {
    expect((await signed(batch('101', 'a'))).status).toBe(200);
    expect(await stored('meta')).toEqual(three('a'));

    for (const { status } of await Promise.all([signed(batch('101', 'a')), signed(batch('101', 'a'))])) {
      expect(status).toBe(200);
    }
    expect(await stored('meta')).toEqual(three('a'));
  });

  it('the contact who wrote is stored once', async () => {
    await vi.waitFor(async () => {
      const { rows } = await db.query('SELECT "remoteJid", "pushName" FROM "Contact"');
      expect(rows).toEqual([{ remoteJid, pushName: 'Eva' }]);
    });
  });

  it('is asked for again when the database fails, and is complete when it comes back', async () => {
    await db.query('ALTER TABLE "Message" RENAME TO "MessageAway"');
    try {
      const failed = await signed(batch('101', 'b'));
      expect(failed.status).toBe(503);
      expect(failed.text).not.toMatch(/prisma|table/i);
    } finally {
      await db.query('ALTER TABLE "MessageAway" RENAME TO "Message"');
    }
    expect((await signed(batch('101', 'b'))).status).toBe(200);
    expect(await stored('meta')).toEqual([...three('a'), ...three('b')]);
  });
});

describe('the webhook of the Evolution channel', () => {
  const body = (numberId: string, id: string, key: object = { id, remoteJid, fromMe: false }) => ({
    numberId,
    key,
    pushName: 'Eva',
    message: { conversation: 'hola' },
    messageType: 'conversation',
  });
  const send = (data: object, secret: string) => call('POST', '/webhook/evolution', data, { 'x-webhook-secret': secret });
  const newSecret = async (name: string) =>
    JSON.parse((await admin('POST', `/webhook/evolution/secret/${name}`)).text).webhookSecret as string;

  it('the secret of one instance does not work for another', async () => {
    const [a, b] = [await newSecret('evo-a'), await newSecret('evo-b')];
    expect((await send(body('200', 'own'), a)).status).toBe(200);
    const refused = await send(body('201', 'foreign'), a);
    expect(refused.status).toBe(401);
    expect(JSON.parse(refused.text)).toEqual({ error: 'invalid secret' });
    expect((await send(body('201', 'common'), WEBHOOK_TEST_SECRET)).status).toBe(401);
    expect((await send(body('202', 'foreign'), a)).status).toBe(401);
    expect((await send(body('202', 'common'), WEBHOOK_TEST_SECRET)).status).toBe(200);
    expect(await stored('evo-a')).toEqual([{ id: 'own', type: 'conversation' }]);
    expect(await stored('evo-b')).toEqual([]);
    expect(await stored('evo-c')).toEqual([{ id: 'common', type: 'conversation' }]);

    // Neither the secret nor its hash is read back.
    const instances = await admin('GET', '/instance/fetchInstances');
    expect(instances.status).toBe(200);
    expect(instances.text).toContain('evo-a');
    for (const hidden of [a, b, 'webhookSecret']) expect(instances.text).not.toContain(hidden);

    const { status } = await call('DELETE', '/webhook/evolution/secret/evo-b', undefined, { apikey: 'token-200' });
    expect(status).toBe(401);
    expect((await admin('POST', '/webhook/evolution/secret/meta')).status).toBe(400);
  });

  it('an incoming message needs its chat', async () => {
    const contacts = async () =>
      (
        await db.query(
          `SELECT c.id, c."pushName" FROM "Contact" c JOIN "Instance" i ON i.id = c."instanceId"
           WHERE i.name = 'evo-c' ORDER BY 1`,
        )
      ).rows;
    await vi.waitFor(async () => expect(await contacts()).toHaveLength(1));
    const before = await contacts();
    const res = await send({ ...body('202', 'x', {}), pushName: 'Other' }, WEBHOOK_TEST_SECRET);
    expect(res.status).toBe(400);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await contacts()).toEqual(before);
    expect(await stored('evo-c')).toHaveLength(1);
  });
});
