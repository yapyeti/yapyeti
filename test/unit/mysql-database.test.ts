import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkPages, checkRetention } from '../fixtures/call-history';
import { checkTies, storeTies } from '../fixtures/pages';

vi.mock('@api/server.module', () => ({ waMonitor: {}, chatbotController: { emit: vi.fn() } }));

/**
 * Against a real MySQL, with its migrations and its client:
 *   export DATABASE_PROVIDER=mysql DATABASE_CONNECTION_URI=mysql://user:password@host:3306/any
 *   npm run db:generate && npx vitest run test/unit/mysql-database.test.ts
 * It uses a database of its own and drops it. With any other provider it is skipped.
 */
const enabled = process.env.DATABASE_PROVIDER === 'mysql';
const databaseName = `yapyeti_test_${Date.now().toString(36)}`;
const logger = { verbose: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() };
const jid = (n: number) => `${1000 + n}@s.whatsapp.net`;

describe.skipIf(!enabled)('MySQL', () => {
  let db: any;
  let sql: any;
  let baileys: any;
  let meta: any;
  let chatwoot: any;
  let recorded: any;
  let asked: any[] = [];

  /** Rows of the plan of the queries the last call made. */
  const plans = async () => {
    const rows = [];
    for (const query of asked) rows.push(...(await db.$queryRaw(sql.sql`EXPLAIN ${query}`)));
    return rows.map(({ key }: any) => key);
  };
  const message = (id: string, remoteJid: string, messageTimestamp: number, extra: any = {}) => ({
    instanceId: 'a',
    key: { id, remoteJid, fromMe: false },
    messageType: 'conversation',
    message: { conversation: id },
    messageTimestamp,
    source: 'web',
    status: 'DELIVERY_ACK',
    ...extra,
  });

  beforeAll(async () => {
    const uri = Object.assign(new URL(process.env.DATABASE_CONNECTION_URI), { pathname: `/${databaseName}` }).href;
    process.env.DATABASE_CONNECTION_URI = uri;
    // The migrations of MySQL, wherever `npm run db:deploy` leaves its copy.
    execFileSync('npm', ['run', 'db:deploy'], { env: process.env, stdio: 'pipe' });

    ({ Prisma: sql } = await import('@prisma/client'));
    const { PrismaRepository } = await import('@api/repository/repository.service');
    const { BaileysStartupService } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service');
    const { BusinessStartupService } = await import('@api/integrations/channel/meta/whatsapp.business.service');
    const { ChatwootService } = await import('@api/integrations/chatbot/chatwoot/services/chatwoot.service');
    const configService: any = { get: () => ({ PROVIDER: 'mysql', CONNECTION: { URI: uri } }) };
    db = new PrismaRepository(configService);
    const run =
      (method: string) =>
      (strings: any, ...values: any[]) => {
        const query = Array.isArray(strings) ? sql.sql(strings, ...values) : strings;
        asked.push(query);
        return db[method](query);
      };
    const prismaRepository = new Proxy(db, {
      get: (target, name: string) => (/^\$(query|execute)Raw$/.test(name) ? run(name) : target[name]),
    });
    recorded = prismaRepository;
    const parts = { logger, configService, prismaRepository, instance: { id: 'a' } };
    baileys = Object.assign(Object.create(BaileysStartupService.prototype), parts);
    meta = Object.assign(Object.create(BusinessStartupService.prototype), parts);
    chatwoot = Object.assign(Object.create(ChatwootService.prototype), parts, {
      isImportHistoryAvailable: () => false,
    });

    for (const id of ['a', 'b']) await db.instance.create({ data: { id, name: id } });
    const many = Array.from({ length: 6000 }, (_, i) => message(`M-${i}`, jid(i % 200), 1_700_000_000 + i));
    await db.message.createMany({ data: many });
    await db.message.createMany({ data: [message('OTHER', jid(1), 1_800_000_000, { instanceId: 'b' })] });
    await db.$executeRawUnsafe('ANALYZE TABLE Message');
  }, 120_000);

  afterAll(async () => {
    await db?.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    await db?.$disconnect();
  });

  it('lists each chat once with its last message, through the index', async () => {
    asked = [];
    const chats = await baileys.fetchChats({});
    expect(chats).toHaveLength(200);
    for (const { remoteJid, lastMessage } of chats) {
      const n = Number(remoteJid.split('@')[0]) - 1000;
      expect(lastMessage.message).toEqual({ conversation: `M-${5800 + n}` });
    }
    expect(await plans()).toContain('Message_instanceId_remoteJid_messageTimestamp_idx');
  });

  it('lists a chat once when its last two messages came in the same second', async () => {
    const same = ['T-1', 'T-2'].map((id) => message(id, 'tie@s.whatsapp.net', 1_600_000_000));
    await db.message.createMany({ data: same });
    expect(await baileys.fetchChats({ where: { remoteJid: 'tie@s.whatsapp.net' } })).toHaveLength(1);
  });

  it('keeps the filters by chat and by date of the last message, and the pages', async () => {
    const between = (from: number, to: number) => ({
      gte: new Date((1_700_000_000 + from) * 1000).toISOString(),
      lte: new Date((1_700_000_000 + to) * 1000).toISOString(),
    });
    const jids = async (query: any) => (await baileys.fetchChats(query)).map((chat: any) => chat.remoteJid).sort();
    expect(await jids({ where: { remoteJid: jid(7) } })).toEqual([jid(7)]);
    expect(await jids({ where: { messageTimestamp: between(5800, 5802) } })).toEqual([jid(0), jid(1), jid(2)]);
    // These chats have messages in that range, but newer ones too.
    expect(await jids({ where: { messageTimestamp: between(0, 10) } })).toEqual([]);
    expect(await jids({ take: 5, skip: 198 })).toHaveLength(3);
  });

  it('finds a message by its id through the index, also one longer than what the index keeps', async () => {
    const long = 'L'.repeat(191);
    await db.message.createMany({ data: ['x', 'y'].map((end) => message(long + end, 'long@s.whatsapp.net', 1)) });
    asked = [];
    expect(await baileys.findStoredMessage('M-42')).toMatchObject({ message: { conversation: 'M-42' } });
    expect(await chatwoot.getMessageByKeyId({ instanceId: 'a' }, 'M-43')).toMatchObject({
      messageTimestamp: 1_700_000_043,
    });
    expect(await plans()).toEqual(['Message_instanceId_keyId_idx', 'Message_instanceId_keyId_idx']);
    expect(await baileys.findStoredMessage(`${long}y`)).toMatchObject({ message: { conversation: `${long}y` } });
    expect(await baileys.findStoredMessage('OTHER')).toBeFalsy();
    expect(await baileys.findStoredMessage('m-42')).toBeFalsy();
  });

  it('looks for a stored message through the index, whoever asks', async () => {
    const key = { id: 'M-45', remoteJid: jid(45), fromMe: false };
    asked = [];
    expect(await baileys.storedCopy(key)).toMatchObject({ message: { conversation: 'M-45' } });
    expect(await baileys.storedCopy({ ...key, id: 'OTHER' })).toBeFalsy();
    for (const channel of [baileys, meta]) {
      const { messages } = await channel.fetchMessages({ where: { key: { id: 'M-45' } } });
      expect(messages).toMatchObject({ total: 1, records: [{ message: { conversation: 'M-45' } }] });
    }
    expect(await plans()).toEqual(asked.map(() => 'Message_instanceId_keyId_idx'));
    expect(asked).toHaveLength(4);
  });

  it('links a message to Chatwoot, counts the unread ones and marks them as read', async () => {
    const stored = await db.message.findFirst({ where: { instanceId: 'a', messageTimestamp: 1_700_000_044 } });
    await chatwoot.updateChatwootMessageId(stored, { messageId: 7, conversationId: 8 }, { instanceId: 'a' });
    expect(await db.message.count({ where: { chatwootMessageId: 7 } })).toBe(1);
    asked = [];
    expect(await baileys.countUnreadMessages(jid(3))).toBe(30);
    expect(await plans()).toEqual(['Message_instanceId_remoteJid_messageTimestamp_idx']);
    expect(await baileys.updateMessagesReadedByTimestamp(jid(3), 1_700_000_203)).toBe(2);
    expect(await baileys.countUnreadMessages(jid(3))).toBe(28);
    expect(await baileys.countUnreadMessages(jid(4))).toBe(30);
  });

  it('adds and removes a label, in a new chat and in a stored one', async () => {
    const labels = async () => (await db.chat.findFirst({ where: { instanceId: 'a', remoteJid: jid(5) } })).labels;
    await baileys.addLabel('1', 'a', jid(5));
    await baileys.addLabel('2', 'a', jid(5));
    await baileys.addLabel('2', 'a', jid(5));
    expect(await labels()).toEqual(['1', '2']);
    await baileys.removeLabel('1', 'a', jid(5));
    expect(await labels()).toEqual(['2']);
  });

  it('writes to a contact who wrote first and, within the limit, to a new one', async () => {
    const { guardedSend } = await import('@api/services/send-limits');
    const sendLimits = { perMinute: 60, perDay: 200, unknownPerDay: 1, typingMs: 1 };
    await db.instance.update({ where: { id: 'a' }, data: { sendLimits } });
    const socket: any = { sendPresenceUpdate: async () => undefined, presenceSubscribe: async () => undefined };
    const send = (to: string) => guardedSend(recorded, 'a', socket, to, async () => 'sent' as any, vi.fn());

    asked = [];
    expect(await send(jid(6))).toBe('sent');
    const [ofChat] = asked.filter(({ sql }) => sql.includes('SELECT 1 FROM Message'));
    asked = [ofChat];
    expect(await plans()).toEqual(['Message_instanceId_remoteJid_messageTimestamp_idx']);
    // Who writes from a LID, known by the number.
    await db.message.createMany({
      data: [
        message('ALT', '71@lid', 1, {
          key: { id: 'ALT', remoteJid: '71@lid', remoteJidAlt: '9000@s.whatsapp.net', fromMe: false },
        }),
      ],
    });
    expect(await send('9000@s.whatsapp.net')).toBe('sent');
    expect(await send('9001@s.whatsapp.net')).toBe('sent');
    await expect(send('9002@s.whatsapp.net')).rejects.toThrow('sem contato');
  });

  it('gives what ties in pages, each one once', async () => {
    await db.instance.create({ data: { id: 'ties', name: 'ties' } });
    await storeTies(db, 'ties');
    const [web, official] = [baileys, meta].map((channel) =>
      Object.assign(Object.create(Object.getPrototypeOf(channel)), channel, { instance: { id: 'ties' } }),
    );
    await checkTies(db, web, official);
  });

  it('gives the calls by pages, and only the ones of their instance', () => checkPages(db));

  it('deletes the old calls a few at a time', () => checkRetention(db));

  it('stores a Typebot bot and its settings', async () => {
    const bot = { url: 'https://bot.example', typebot: 'flow', instanceId: 'a' };
    expect(await db.typebot.create({ data: bot })).toMatchObject({ splitMessages: false, timePerChar: 50 });
    const settings = { instanceId: 'a', splitMessages: true, timePerChar: 20 };
    expect(await db.typebotSetting.create({ data: settings })).toMatchObject({ splitMessages: true, timePerChar: 20 });
  });

  it('keeps the OpenAI credentials apart in each instance', async () => {
    const create = (instanceId: string, name: string, apiKey: string) =>
      db.openaiCreds.create({ data: { instanceId, name, apiKey } });
    await create('a', 'main', 'k1');
    await expect(create('b', 'main', 'k1')).resolves.toMatchObject({ instanceId: 'b' });
    await expect(create('a', 'main', 'k2')).rejects.toMatchObject({ code: 'P2002' });
    await expect(create('a', 'other', 'k1')).rejects.toMatchObject({ code: 'P2002' });
  });

  it('goes on with a migration of indexes that was cut half way', async () => {
    const indexes = async () => {
      const rows =
        await db.$queryRaw`SELECT DISTINCT table_name AS t, index_name AS i FROM information_schema.statistics
        WHERE table_schema = DATABASE() AND table_name IN ('Message', 'OpenaiCreds') ORDER BY t, i`;
      return rows.map(({ i }: any) => i);
    };
    const deployAgain = async () => {
      for (const name of [
        '20261224100100_openai_creds_unique_per_instance',
        '20261224100200_add_message_key_indexes',
      ]) {
        // As Prisma leaves it when the process dies.
        await db.$executeRaw`UPDATE _prisma_migrations SET finished_at = NULL
          WHERE migration_name = ${name} AND rolled_back_at IS NULL`;
        const args = [
          'prisma',
          'migrate',
          'resolve',
          '--rolled-back',
          name,
          '--schema',
          './prisma/mysql-schema.prisma',
        ];
        execFileSync('npx', args, { env: process.env, stdio: 'pipe' });
      }
      execFileSync('npm', ['run', 'db:deploy'], { env: process.env, stdio: 'pipe' });
    };
    const complete = await indexes();
    await db.$executeRawUnsafe('DROP INDEX `Message_instanceId_keyId_idx` ON `Message`');
    await db.$executeRawUnsafe('DROP INDEX `OpenaiCreds_instanceId_apiKey_key` ON `OpenaiCreds`');
    await deployAgain();
    expect(await indexes()).toEqual(complete);
    // Cut after the last index, before Prisma writes that it finished.
    await deployAgain();
    expect(await indexes()).toEqual(complete);
  }, 60_000);
});
