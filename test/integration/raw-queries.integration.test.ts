import { execFileSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DATABASE_URI, databaseClient } from './env';

vi.mock('@api/server.module', () => ({ waMonitor: {}, chatbotController: { emit: vi.fn() } }));

// Every query written by hand, run by the method that owns it, in each kind of schema an installation can have.
const databaseName = `raw_${Date.now().toString(36)}`;
const chat = '1001@s.whatsapp.net';
const logger = { verbose: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() };
const configService: any = { get: () => ({ PROVIDER: 'postgresql', CONNECTION: { URI: process.env.DATABASE_CONNECTION_URI } }) };
const shared = process.env.DATABASE_CONNECTION_URI;

afterAll(async () => {
  process.env.DATABASE_CONNECTION_URI = shared;
  const admin = databaseClient();
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.end();
});

// `public` goes last: while it is empty, a query without its schema has nowhere to land.
describe.each(['evolution_api', 'Tenant B-1', 'public'])('queries written by hand in the schema %s', (schema) => {
  let db: any;
  let baileys: any;
  let chatwoot: any;
  let guardedSend: any;
  const instanceId = 'raw-instance';

  beforeAll(async () => {
    const uri = Object.assign(new URL(DATABASE_URI), { pathname: `/${databaseName}` });
    uri.searchParams.set('schema', schema);
    process.env.DATABASE_CONNECTION_URI = uri.href;
    execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], {
      env: { ...process.env, DATABASE_PROVIDER: 'postgresql' },
      stdio: 'pipe',
    });

    const { PrismaRepository } = await import('@api/repository/repository.service');
    const { BaileysStartupService } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service');
    const { ChatwootService } = await import('@api/integrations/chatbot/chatwoot/services/chatwoot.service');
    ({ guardedSend } = await import('@api/services/send-limits'));
    db = new PrismaRepository(configService);
    baileys = Object.assign(Object.create(BaileysStartupService.prototype), {
      logger,
      configService,
      prismaRepository: db,
      instance: { id: instanceId },
    });
    chatwoot = Object.assign(Object.create(ChatwootService.prototype), {
      logger,
      configService,
      prismaRepository: db,
      isImportHistoryAvailable: () => false,
    });

    const limits = { perMinute: 60, perDay: 200, unknownPerDay: 1, typingMs: 1 };
    await db.instance.create({ data: { id: instanceId, name: instanceId, sendLimits: limits } });
    await db.message.create({
      data: {
        instanceId,
        key: { id: 'IN-1', remoteJid: chat, fromMe: false },
        messageType: 'conversation',
        message: { conversation: 'hola' },
        messageTimestamp: 1_700_000_000,
        source: 'web',
        status: 'DELIVERY_ACK',
      },
    });
  });

  afterAll(() => db?.$disconnect());

  it('finds a stored message', async () => {
    expect(await baileys.findStoredMessage('IN-1')).toMatchObject({ message: { conversation: 'hola' } });
    expect(await chatwoot.getMessageByKeyId({ instanceId }, 'IN-1')).toMatchObject({ messageType: 'conversation' });
  });

  it('links a message to Chatwoot', async () => {
    const message = await db.message.findFirst({ where: { instanceId } });
    await chatwoot.updateChatwootMessageId(message, { messageId: 7, conversationId: 8 }, { instanceId });
    expect(await db.message.findFirst({ where: { instanceId } })).toMatchObject({ chatwootMessageId: 7 });
  });

  it('adds and removes a label, in a new chat and in a stored one', async () => {
    const labels = async () => (await db.chat.findFirst({ where: { instanceId, remoteJid: chat } })).labels;
    await baileys.addLabel('1', instanceId, chat);
    await baileys.addLabel('2', instanceId, chat);
    expect(await labels()).toEqual(['1', '2']);
    await baileys.removeLabel('1', instanceId, chat);
    expect(await labels()).toEqual(['2']);
  });

  it('lists the chats, with and without filters', async () => {
    await db.contact.create({ data: { instanceId, remoteJid: chat, pushName: 'Maria' } });
    const messageTimestamp = { gte: '2023-01-01', lte: '2024-01-01' };
    for (const query of [{}, { where: { remoteJid: chat, messageTimestamp }, take: 5, skip: 0 }]) {
      expect(await baileys.fetchChats(query)).toMatchObject([{ remoteJid: chat, pushName: 'Maria' }]);
    }
  });

  it('counts the unread messages and marks them as read', async () => {
    expect(await baileys.countUnreadMessages(chat)).toBe(1);
    expect(await baileys.updateMessagesReadedByTimestamp(chat, 1_700_000_001)).toBe(1);
    expect(await baileys.countUnreadMessages(chat)).toBe(0);
  });

  it('writes to a contact who wrote first and, within the limit, to a new one', async () => {
    const socket: any = { sendPresenceUpdate: vi.fn(async () => undefined), presenceSubscribe: vi.fn(async () => undefined) };
    const send = (jid: string) => guardedSend(db, instanceId, socket, jid, async () => 'sent', vi.fn());

    expect(await send(chat)).toBe('sent');
    expect(await send('1002@s.whatsapp.net')).toBe('sent');
    await expect(send('1003@s.whatsapp.net')).rejects.toThrow('sem contato');
  });
});
