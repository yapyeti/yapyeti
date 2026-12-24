import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { PrismaRepository } from '@api/repository/repository.service';

import { DATABASE_URI, databaseClient } from './env';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() }, waMonitor: {} }));

const id = randomUUID();
const name = `history-${id}`;
// Deleting 5000 rows still changes the public schema's index sizes and query plans.
// Migrate a dedicated schema and discard only that schema at the end of the suite.
const schema = 'history_' + id.replace(/-/g, '');
const uri = new URL(DATABASE_URI);
uri.searchParams.set('schema', schema);
const admin = databaseClient();
let created = false;
const config: Record<string, unknown> = {
  DATABASE: {
    CONNECTION: { URI: uri.href },
    SAVE_DATA: { HISTORIC: true, CONTACTS: true, CHATS: true },
  },
  LOG: { BAILEYS: 'silent', LEVEL: [] },
  CHATWOOT: { ENABLED: false },
};
const settings = { get: (key: string) => config[key] ?? {} } as any;
const db = new PrismaRepository(settings);
const service: any = new BaileysStartupService(settings, {} as any, db, {} as any, {} as any, {} as any, {} as any);
const where = { instanceId: id };
const jid = '111@lid';

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  created = true;
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', './prisma/postgresql-schema.prisma'], {
    env: { ...process.env, DATABASE_PROVIDER: 'postgresql', DATABASE_CONNECTION_URI: uri.href },
    stdio: 'pipe',
  });
  await db.instance.create({ data: { id, name, integration: 'WHATSAPP-BAILEYS', connectionStatus: 'close' } });
  service.instance.name = name;
  service.instanceId = id;
  service.sendDataWebhook = vi.fn();
  service.profilePicture = vi.fn(async () => ({ profilePictureUrl: null }));
});

afterAll(async () => {
  try {
    await db.$disconnect();
    if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  } finally {
    await admin.end();
  }
});

const message = (key: string) => ({
  key: { id: key, remoteJid: jid, fromMe: false, participant: null },
  message: { conversation: 'synthetic history' },
  messageTimestamp: 1700000000,
  pushName: null,
  status: null,
});

describe('Baileys history with PostgreSQL', () => {
  it('stores the null-count chat and all 5000 messages from the same event', async () => {
    await service.messageHandle['messaging-history.set']({
      chats: [{ id: jid, unreadCount: null, name: null, accountLid: null }],
      contacts: [{ id: jid, notify: null, name: null, phoneNumber: null }],
      messages: Array.from({ length: 5000 }, (_, i) => message(`history-${i}`)),
    });
    expect(await db.chat.findFirst({ where: { ...where, remoteJid: jid } })).toMatchObject({
      name: null,
      unreadMessages: 0,
    });
    expect(await db.message.count({ where })).toBe(5000);
  });

  it('keeps the good chat and message when other chat and contact rows exceed varchar(100)', async () => {
    const badId = 'x'.repeat(101);
    const good = '222@lid';
    const before = await db.message.count({ where });
    await service.messageHandle['messaging-history.set']({
      chats: [{ id: badId }, { id: good, name: null, unreadCount: 4 }],
      contacts: [
        { id: badId, name: 'synthetic' },
        { id: good, name: 'valid contact' },
      ],
      messages: [message('history-after-failed-chat')],
    });
    expect(await db.message.count({ where })).toBe(before + 1);
    expect(await db.chat.findFirst({ where: { ...where, remoteJid: good } })).toMatchObject({ unreadMessages: 4 });
    expect(await db.chat.count({ where: { ...where, remoteJid: badId } })).toBe(0);
    expect(await db.contact.count({ where: { ...where, remoteJid: badId } })).toBe(0);
    expect(await db.contact.findFirst({ where: { ...where, remoteJid: good } })).toMatchObject({
      pushName: 'valid contact',
    });
  });

  it('saves a valid message after twenty out-of-range PostgreSQL integers and a malformed participant', async () => {
    const before = await db.message.count({ where });
    const malformed = message('broken-participant');
    await service.messageHandle['messaging-history.set']({
      chats: [],
      contacts: [],
      messages: [
        { ...malformed, key: { ...malformed.key, participant: 42 } },
        ...Array.from({ length: 20 }, (_, i) => ({ ...message('overflow-' + i), messageTimestamp: 3000000000 })),
        message('valid-tail'),
      ],
    });
    expect(await db.message.count({ where })).toBe(before + 1);
    expect(await db.message.count({ where: { ...where, key: { path: ['id'], equals: 'valid-tail' } } })).toBe(1);
  });

  it('keeps chat-only and mixed history when Chatwoot is enabled globally', async () => {
    const original = config.CHATWOOT;
    config.CHATWOOT = { ENABLED: true };
    try {
      const remoteJid = '444@lid';
      await service.messageHandle['messaging-history.set']({ chats: [{ id: remoteJid }], contacts: [], messages: [] });
      expect(await db.chat.count({ where: { ...where, remoteJid } })).toBe(1);
      const before = await db.message.count({ where });
      await service.messageHandle['messaging-history.set']({
        chats: [],
        contacts: [],
        messages: [{ ...message('invalid-date'), messageTimestamp: 'invalid' }, message('good-date')],
      });
      expect(await db.message.count({ where })).toBe(before + 1);
    } finally {
      config.CHATWOOT = original;
    }
  });

  it('handles null live fields without overwriting existing chat state', async () => {
    const remoteJid = '333@lid';
    await service.chatHandle['chats.upsert']([{ id: remoteJid, name: null, unreadCount: null }, { id: null }]);
    const read = () => db.chat.findFirst({ where: { ...where, remoteJid } });
    expect(await read()).toMatchObject({ name: null, unreadMessages: 0 });
    await service.chatHandle['chats.update']([{ id: remoteJid, name: 'test', unreadCount: 3 }]);
    await service.chatHandle['chats.update']([{ id: remoteJid, name: null, unreadCount: null }, { id: null }]);
    expect(await read()).toMatchObject({ name: 'test', unreadMessages: 3 });
  });
});
