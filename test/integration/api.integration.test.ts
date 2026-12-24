// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { guardedSend } from '@api/services/send-limits';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { postgresSchemaFrom } from '@utils/postgresSchema';
import { describe, expect, it, vi } from 'vitest';

import { API_URL, DATABASE_URI, GLOBAL_API_KEY } from './env';

// Instance names persist in the database between runs, so every run gets its own.
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const nameA = `evolu8-a-${suffix}`;
const nameB = `evolu8-b-${suffix}`;

type Json = Record<string, any>;

async function call(path: string, init: { method?: string; key?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (init.key !== undefined) headers.apikey = init.key;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let json: Json | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

describe('API integration (Baileys, no WhatsApp login)', () => {
  let tokenA: string;
  let tokenB: string;

  it('serves the welcome banner on GET /', async () => {
    const res = await call('/');
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      message: 'Welcome to YapYeti, it is working!',
      notice: 'This system uses Evolution API',
      version: '3.0.1',
      compatibleWith: 'Evolution API 2.4.0',
    });
  });

  it('denies instance creation without an apikey', async () => {
    const res = await call('/instance/create', {
      method: 'POST',
      body: { instanceName: nameA, integration: 'WHATSAPP-BAILEYS' },
    });
    expect(res.status).toBe(401);
  });

  it('denies instance creation with an unknown apikey', async () => {
    const res = await call('/instance/create', {
      method: 'POST',
      key: 'not-a-real-key',
      body: { instanceName: nameA, integration: 'WHATSAPP-BAILEYS' },
    });
    expect(res.status).toBe(401);
  });

  it('defaults to Baileys with full history when integration is omitted', async () => {
    const instanceName = `default-${suffix}`;
    const res = await call('/instance/create', { method: 'POST', key: GLOBAL_API_KEY, body: { instanceName } });
    try {
      expect(res.status).toBe(201);
      expect(res.json.instance.integration).toBe('WHATSAPP-BAILEYS');
      expect(res.json.settings.syncFullHistory).toBe(true);
    } finally {
      await call(`/instance/delete/${instanceName}`, { method: 'DELETE', key: GLOBAL_API_KEY });
    }
  });

  it('creates a Baileys instance with the global key and returns its token', async () => {
    const res = await call('/instance/create', {
      method: 'POST',
      key: GLOBAL_API_KEY,
      body: { instanceName: nameA, integration: 'WHATSAPP-BAILEYS' },
    });
    expect(res.status).toBe(201);
    expect(res.json?.instance).toEqual(
      expect.objectContaining({ instanceName: nameA, integration: 'WHATSAPP-BAILEYS' }),
    );
    expect(typeof res.json?.hash).toBe('string');
    expect(res.json.settings.syncFullHistory).toBe(true);
    tokenA = res.json?.hash;
  });

  it('lists the created instance through fetchInstances with the global key', async () => {
    const res = await call(`/instance/fetchInstances?instanceName=${nameA}`, { key: GLOBAL_API_KEY });
    expect(res.status).toBe(200);
    expect(res.json).toHaveLength(1);
    expect(res.json?.[0]).toEqual(expect.objectContaining({ name: nameA, token: tokenA }));
  });

  it('reports the instance connection state with its own token', async () => {
    const res = await call(`/instance/connectionState/${nameA}`, { key: tokenA });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ instance: { instanceName: nameA, state: 'close' } });
  });

  it('rejects calls without a linked session and history requests without a saved anchor', async () => {
    const voice = await call(`/voip/place/${nameA}`, {
      method: 'POST',
      key: tokenA,
      body: { number: '00000000' },
    });
    expect(voice.status).toBe(400);
    expect(JSON.stringify(voice.json)).toContain('no WhatsApp session');
    const history = await call(`/chat/fetchHistoryOnDemand/${nameA}`, {
      method: 'POST',
      key: tokenA,
      body: { chat: '00000000' },
    });
    expect(history.status).toBe(404);
    expect(JSON.stringify(history.json)).toContain('No saved message');
  });

  it('creates a second instance and blocks its token on the first one', async () => {
    const created = await call('/instance/create', {
      method: 'POST',
      key: GLOBAL_API_KEY,
      body: { instanceName: nameB, integration: 'WHATSAPP-BAILEYS', syncFullHistory: false },
    });
    expect(created.status).toBe(201);
    expect(created.json.settings.syncFullHistory).toBe(false);
    tokenB = created.json?.hash;

    const res = await call(`/instance/connectionState/${nameA}`, { key: tokenB });
    expect(res.status).toBe(401);
  });

  it('scopes history status to the authorized instance', async () => {
    const path = '/instance/historyStatus/' + nameA;
    const own = await call(path, { key: tokenA });
    expect(own.json?.history).toMatchObject({ received: 0, pending: 0, progress: null });
    expect((await call(path, { key: tokenB })).status).toBe(401);
  });

  it('scopes voice settings to one instance and requires explicit caller authorization', async () => {
    const route = '/voip/settings/' + nameA;
    const body = { autoAnswerMode: 'all', autoAnswerDelayMs: 15000, autoAnswer: true, record: false };
    expect((await call(route, { method: 'POST', key: tokenB, body })).status).toBe(401);
    expect((await call(route, { method: 'POST', key: tokenA, body: { autoAnswer: true } })).status).toBe(400);
    const updated = await call(route, { method: 'POST', key: tokenA, body });
    expect(updated.status).toBe(200);
    expect(updated.json.settings).toMatchObject(body);
    const other = await call('/voip/status/' + nameB, { method: 'POST', key: tokenB, body: {} });
    expect(other.json.settings.autoAnswer).toBe(false);
  });

  it('blocks a cross-instance delete', async () => {
    const res = await call(`/instance/delete/${nameA}`, { method: 'DELETE', key: tokenB });
    expect(res.status).toBe(401);
  });

  it('deletes an instance with its own token and removes it from the listing', async () => {
    const res = await call(`/instance/delete/${nameA}`, { method: 'DELETE', key: tokenA });
    expect(res.status).toBe(200);

    // The delete answers before the removal listener finishes (in-memory entry and rows), so the
    // listing settles on 404 "not found" a moment later.
    await vi.waitFor(
      async () => {
        const listed = await call(`/instance/fetchInstances?instanceName=${nameA}`, { key: GLOBAL_API_KEY });
        expect(listed.status).toBe(404);
      },
      { timeout: 15_000, interval: 250 },
    );
  });

  it('cleans up the second instance', async () => {
    const res = await call(`/instance/delete/${nameB}`, { method: 'DELETE', key: tokenB });
    expect(res.status).toBe(200);
  });
});

it('isolates and persists Baileys limits via settings', async () => {
  const instanceName = 'limits-' + suffix;
  const key = GLOBAL_API_KEY;
  const path = '/settings/sendLimits/' + instanceName;
  const created = await call('/instance/create', {
    key,
    method: 'POST',
    body: { instanceName, integration: 'WHATSAPP-BAILEYS' },
  });
  expect(created.status).toBe(201);
  try {
    const limits = { perMinute: 10, perDay: 200, unknownPerDay: 3, typingMs: 3000 };
    expect((await call(path, { key })).json?.sendLimits).toEqual(limits);
    expect((await call(path, { key, method: 'POST', body: { ...limits, perMinute: 0 } })).status).toBe(400);
    const body = { ...limits, unknownPerDay: 0 };
    expect((await call(path, { key, method: 'POST', body })).status).toBe(200);
    expect((await call(path, { key })).json?.sendLimits).toEqual(body);
    const resume = await call('/settings/resumeSending/' + instanceName, { key, method: 'POST' });
    expect(resume.json).toEqual({ sendLimits: body, sendStop: null });
  } finally {
    await call('/instance/delete/' + instanceName, { key, method: 'DELETE' });
  }
});

it('checks incoming history by either address only in the sending instance', async () => {
  const db = new PrismaClient({ adapter: new PrismaPg(DATABASE_URI, { schema: postgresSchemaFrom(DATABASE_URI) }) });
  const send = vi.fn();
  const socket = { sendPresenceUpdate: vi.fn(async () => undefined) };
  const limits = { perMinute: 10, perDay: 200, unknownPerDay: 0, typingMs: 1 };
  const names = ['a-', 'b-'].map((prefix) => prefix + suffix);
  try {
    const [a, b] = await Promise.all(names.map((name) => db.instance.create({ data: { name, sendLimits: limits } })));
    await db.message.create({
      data: {
        instanceId: a.id,
        key: { remoteJid: '1001@lid', remoteJidAlt: '1002@s.whatsapp.net', fromMe: false },
        messageType: 'fixture',
        message: {},
        source: 'web',
        messageTimestamp: 1,
      },
    });
    for (const jid of ['1001@lid', '1002@s.whatsapp.net']) {
      await guardedSend(db as any, a.id, socket as any, jid, send, vi.fn());
      await expect(guardedSend(db as any, b.id, socket as any, jid, send, vi.fn())).rejects.toThrow('sem contato');
    }
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    await db.instance.deleteMany({ where: { name: { in: names } } });
    await db.$disconnect();
  }
});
