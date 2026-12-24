import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { call, createInstance, deleteInstance, type TestInstance, uniqueSuffix } from './client';
import { databaseClient } from './env';

const suffix = uniqueSuffix();
const remoteJid = '00000000001@s.whatsapp.net';
const db = databaseClient();
const botIds = { a: `typebot-a-${suffix}`, b: `typebot-b-${suffix}` };
const difyBotB = `dify-b-${suffix}`;
const credsB = `creds-b-${suffix}`;

let a: TestInstance;
let b: TestInstance;

const settings = {
  expire: 0,
  keywordFinish: 'bye',
  delayMessage: 1000,
  unknownMessage: 'unknown',
  listeningFromMe: false,
  stopBotFromMe: false,
  keepOpen: false,
  debounceTime: 0,
  ignoreJids: [],
  splitMessages: false,
  timePerChar: 0,
};

async function seedSessions() {
  await db.query('DELETE FROM "IntegrationSession" WHERE "remoteJid" = $1', [remoteJid]);
  for (const [instance, botId] of [
    [a, botIds.a],
    [b, botIds.b],
  ] as const) {
    await db.query(
      `INSERT INTO "IntegrationSession" (id, "sessionId", "remoteJid", status, type, "botId", "instanceId", "updatedAt")
       VALUES ($1, 's', $2, 'opened', 'typebot', $3, $4, now())`,
      [`session-${botId}`, remoteJid, botId, instance.id],
    );
  }
}

async function sessionStatus(instance: TestInstance): Promise<string | null> {
  const { rows } = await db.query(
    'SELECT status FROM "IntegrationSession" WHERE "remoteJid" = $1 AND "instanceId" = $2',
    [remoteJid, instance.id],
  );
  return rows[0]?.status ?? null;
}

beforeAll(async () => {
  await db.connect();
  a = await createInstance(`bots-a-${suffix}`);
  b = await createInstance(`bots-b-${suffix}`);

  for (const [instance, botId] of [
    [a, botIds.a],
    [b, botIds.b],
  ] as const) {
    await db.query(
      `INSERT INTO "Typebot" (id, enabled, url, typebot, "triggerType", "instanceId", "updatedAt")
       VALUES ($1::text, true, 'https://typebot.example', $1::text, 'none', $2, now())`,
      [botId, instance.id],
    );
  }
  await db.query(
    `INSERT INTO "Dify" (id, enabled, "botType", "apiUrl", "apiKey", "triggerType", "instanceId", "updatedAt")
     VALUES ($1, true, 'chatBot', 'https://dify.example', 'dify-key-of-b', 'none', $2, now())`,
    [difyBotB, b.id],
  );
  await db.query(
    `INSERT INTO "OpenaiCreds" (id, name, "apiKey", "instanceId", "updatedAt") VALUES ($1::text, $1::text, $1::text, $2, now())`,
    [credsB, b.id],
  );
});

afterAll(async () => {
  await deleteInstance(a.name);
  await deleteInstance(b.name);
  await db.end();
});

describe('bot sessions with the same contact in two instances', () => {
  beforeEach(seedSessions);

  it.each(['closed', 'delete'])('changes only its own session with status %s', async (status) => {
    const res = await call(`/typebot/changeStatus/${a.name}`, { key: a.token, body: { remoteJid, status } });

    expect(res.status).toBe(200);
    expect(await sessionStatus(a)).toBeNull();
    expect(await sessionStatus(b)).toBe('opened');
  });

  it('closes only its own session when sessions are kept open', async () => {
    const set = await call(`/typebot/settings/${a.name}`, { key: a.token, body: { ...settings, keepOpen: true } });
    expect(set.status).toBe(200);

    await call(`/typebot/changeStatus/${a.name}`, { key: a.token, body: { remoteJid, status: 'closed' } });
    await call(`/typebot/settings/${a.name}`, { key: a.token, body: settings });

    expect(await sessionStatus(a)).toBe('closed');
    expect(await sessionStatus(b)).toBe('opened');
  });
});

describe('bots of another instance', () => {
  it('does not return them by id', async () => {
    const typebot = await call(`/typebot/fetch/${botIds.b}/${a.name}`, { key: a.token });
    const dify = await call(`/dify/fetch/${difyBotB}/${a.name}`, { key: a.token });

    expect(typebot.json).toBeNull();
    expect(dify.text).not.toContain('dify-key-of-b');
  });

  it('does not accept them as fallback', async () => {
    expect((await call(`/dify/settings/${a.name}`, { key: a.token, body: settings })).status).toBe(200);
    const res = await call(`/dify/settings/${a.name}`, { key: a.token, body: { ...settings, fallbackId: difyBotB } });
    expect(res.status).toBeGreaterThanOrEqual(400);

    const fetched = await call(`/dify/fetchSettings/${a.name}`, { key: a.token });
    expect(fetched.text).not.toContain('dify-key-of-b');
  });

  it('does not return a fallback stored before the ownership check', async () => {
    await db.query(
      `INSERT INTO "DifySetting" (id, "difyIdFallback", "instanceId", "updatedAt") VALUES ($1, $2, $3, now())
       ON CONFLICT ("instanceId") DO UPDATE SET "difyIdFallback" = $2`,
      [`setting-${suffix}`, difyBotB, a.id],
    );

    const res = await call(`/dify/fetchSettings/${a.name}`, { key: a.token });
    await db.query('DELETE FROM "DifySetting" WHERE "instanceId" = $1', [a.id]);

    expect(res.status).toBe(200);
    expect(res.text).not.toContain('dify-key-of-b');
  });

  it('does not accept OpenAI credentials of another instance', async () => {
    const bot = { enabled: true, triggerType: 'none', botType: 'assistant', assistantId: 'x', openaiCredsId: credsB };
    expect((await call(`/openai/create/${a.name}`, { key: a.token, body: bot })).status).toBeGreaterThanOrEqual(400);

    const body = { ...settings, openaiCredsId: credsB };
    expect((await call(`/openai/settings/${a.name}`, { key: a.token, body })).status).toBeGreaterThanOrEqual(400);

    const { rows } = await db.query('SELECT 1 FROM "OpenaiSetting" WHERE "instanceId" = $1', [a.id]);
    expect(rows).toHaveLength(0);
  });
});

describe('bots of its own instance', () => {
  it('fetches them and uses them as fallback', async () => {
    const bot = await call(`/typebot/fetch/${botIds.a}/${a.name}`, { key: a.token });
    expect(bot.json).toMatchObject({ id: botIds.a, instanceId: a.id });

    const body = { ...settings, fallbackId: botIds.a };
    expect((await call(`/typebot/settings/${a.name}`, { key: a.token, body })).json.fallbackId).toBe(botIds.a);
    const fetched = await call(`/typebot/fetchSettings/${a.name}`, { key: a.token });
    expect(fetched.json).toMatchObject({ fallbackId: botIds.a, fallback: { id: botIds.a } });
  });

  it('uses its own OpenAI credentials', async () => {
    const creds = await call(`/openai/creds/${b.name}`, { key: b.token });
    expect(creds.text).toContain(credsB);

    const body = { ...settings, openaiCredsId: credsB };
    expect((await call(`/openai/settings/${b.name}`, { key: b.token, body })).status).toBe(200);
  });
});
