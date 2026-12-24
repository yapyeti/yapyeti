import { createHmac } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { call, createInstance, deleteInstance, type TestInstance, uniqueSuffix } from './client';
import { databaseClient, WEBHOOK_TEST_SECRET } from './env';

const suffix = uniqueSuffix();
const db = databaseClient();

let legacy: TestInstance;
let secured: TestInstance;

const settings = {
  enabled: true,
  accountId: '1',
  token: 'chatwoot-user',
  url: 'https://chatwoot.example.test',
  signMsg: false,
  reopenConversation: false,
  conversationPending: false,
  autoCreate: false,
};
const setChatwoot = (instance: TestInstance, extra = {}) =>
  call(`/chatwoot/set/${instance.name}`, { key: instance.token, body: { ...settings, ...extra } });
const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, '');
const event = { event: 'message_created', id: 1 };

beforeAll(async () => {
  await db.connect();
  legacy = await createInstance(`wh-legacy-${suffix}`);
  secured = await createInstance(`wh-secured-${suffix}`);
});

afterAll(async () => {
  for (const instance of [legacy, secured]) if (instance) await deleteInstance(instance.name);
  await db.end();
});

describe('Chatwoot webhook', () => {
  it('a new connection only answers to the URL with its own secret', async () => {
    const set = await setChatwoot(secured);
    expect(set.status).toBe(201);
    const path = pathOf(set.json.webhook_url);
    expect(path).toMatch(/\?secret=[0-9a-f]{64}$/);
    expect(set.json).not.toHaveProperty('webhookSecret');

    const bare = path.split('?')[0];
    for (const wrong of [bare, `${bare}?secret=wrong`, `${bare}?secret=a&secret=b`]) {
      expect((await call(wrong, { body: event })).status).toBe(401);
    }
    const accepted = await call(path, { body: event });
    expect(accepted.status).toBe(200);
    expect(accepted.json).toEqual({ message: 'bot' });

    // Saving the settings again keeps the URL that the inbox already calls.
    expect(pathOf((await setChatwoot(secured, { signMsg: true })).json.webhook_url)).toBe(path);
    const found = await call(`/chatwoot/find/${secured.name}`, { key: secured.token });
    expect(pathOf(found.json.webhook_url)).toBe(path);
  });

  it('answers the same for a wrong secret and without Chatwoot', async () => {
    const answers = [];
    for (const name of [secured.name, legacy.name, `wh-nobody-${suffix}`])
      answers.push(await call(`/chatwoot/webhook/${name}`, { body: event }));
    expect(answers.map(({ status }) => status)).toEqual([401, 401, 401]);
    expect(answers[1].json).toEqual(answers[0].json);
    expect(answers[2].json).toEqual(answers[0].json);
  });

  it('a connection from before the secret keeps working until it is protected on purpose', async () => {
    await setChatwoot(legacy);
    await db.query('update "Chatwoot" set "webhookSecret" = null where "instanceId" = $1', [legacy.id]);
    const bare = `/chatwoot/webhook/${legacy.name}`;

    expect((await call(bare, { body: event })).status).toBe(200);
    expect(pathOf((await setChatwoot(legacy)).json.webhook_url)).toBe(bare);
    expect((await call(bare, { body: event })).status).toBe(200);

    const path = pathOf((await setChatwoot(legacy, { secureWebhook: true })).json.webhook_url);
    expect((await call(bare, { body: event })).status).toBe(401);
    expect((await call(path, { body: event })).status).toBe(200);
  });

  it('rejects an id that is not text or a number', async () => {
    const found = await call(`/chatwoot/find/${secured.name}`, { key: secured.token });
    const res = await call(pathOf(found.json.webhook_url), { body: { ...event, id: { gt: 0 } } });
    expect(res.status).toBe(400);
  });

  it('a caller cannot choose the secret', async () => {
    const chosen = await setChatwoot(secured, { webhookSecret: 'chosen' });
    expect(chosen.json.webhook_url).not.toContain('chosen');
  });
});

describe('Meta and Evolution webhooks', () => {
  const body = { object: 'whatsapp_business_account', entry: [] };
  const sign = (secret: string) => `sha256=${createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex')}`;

  it('Meta: only a body signed with the app secret gets in', async () => {
    expect((await call('/webhook/meta', { body })).status).toBe(401);
    const forged = await call('/webhook/meta', { body, headers: { 'x-hub-signature-256': sign('other') } });
    expect(forged.status).toBe(401);
    const signed = await call('/webhook/meta', { body, headers: { 'x-hub-signature-256': sign(WEBHOOK_TEST_SECRET) } });
    expect(signed.status).toBe(200);
  });

  it('Evolution: only a caller with the secret gets in', async () => {
    expect((await call('/webhook/evolution', { body: { numberId: '1' } })).status).toBe(401);
    const headers = { 'x-webhook-secret': WEBHOOK_TEST_SECRET };
    expect((await call('/webhook/evolution', { body: { numberId: '1' }, headers })).status).toBe(200);
  });
});
