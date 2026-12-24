import { beforeEach, describe, expect, it, vi } from 'vitest';

// The channel services and server.module import each other; only what the handlers call is needed here.
vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn(async () => undefined) }, waMonitor: {} }));

import { chatbotController } from '@api/server.module';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

const remoteJid = ['5511', '900000002'].join('') + '@s.whatsapp.net';

const config: Record<string, unknown> = {
  LOG: { BAILEYS: 'error', LEVEL: [], COLOR: false },
  DATABASE: {
    SAVE_DATA: { NEW_MESSAGE: true, HISTORIC: true, CONTACTS: false, CHATS: false, MESSAGE_UPDATE: false },
  },
  CHATWOOT: { ENABLED: false },
  OPENAI: { ENABLED: false },
  S3: { ENABLE: false },
};

function model() {
  return {
    create: vi.fn(async (args: any) => ({ id: 'row', ...args?.data })),
    createMany: vi.fn(async () => ({ count: 0 })),
    findFirst: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
    count: vi.fn(async () => 0),
    update: vi.fn(async () => ({})),
    updateMany: vi.fn(async () => ({ count: 0 })),
    upsert: vi.fn(async () => ({})),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
}

function cache() {
  return { get: vi.fn(async () => undefined), set: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
}

function newService() {
  const prismaRepository: any = {
    message: model(),
    chat: model(),
    contact: model(),
    messageUpdate: model(),
    instance: model(),
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
  };
  const configService: any = { get: vi.fn((key: string) => config[key] ?? {}) };
  const eventEmitter: any = { emit: vi.fn() };
  const service: any = new BaileysStartupService(
    configService,
    eventEmitter,
    prismaRepository,
    cache() as any,
    cache() as any,
    cache() as any,
    {} as any,
  );
  service.instance.name = 'batch-test';
  service.instanceId = 'instance-id';
  service.sendDataWebhook = vi.fn(async () => undefined);
  service.logger = { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() };
  return { service, prismaRepository };
}

function textMessage(id: string, text: string) {
  return { key: { id, remoteJid, fromMe: false }, message: { conversation: text }, messageTimestamp: 1_700_000_000 };
}

beforeEach(() => vi.clearAllMocks());

describe('messages.upsert keeps the rest of a batch when one message fails', () => {
  it('saves and announces the second message after the first one fails to save', async () => {
    const { service, prismaRepository } = newService();
    prismaRepository.message.create.mockRejectedValueOnce(new Error('Argument `messageType` is missing.'));

    await service.messageHandle['messages.upsert'](
      { messages: [textMessage('BAD1', 'uno'), textMessage('GOOD1', 'dos')], type: 'notify' },
      {},
    );

    expect(prismaRepository.message.create).toHaveBeenCalledTimes(2);
    const announced = service.sendDataWebhook.mock.calls
      .filter(([event]: [string]) => event === 'messages.upsert')
      .map(([, data]: [string, any]) => data?.key?.id);
    expect(announced).toEqual(['GOOD1']);
  });
});

describe('the bots get the number of who writes from a LID', () => {
  const lid = '700100200300400@lid';
  const receive = async (known: string | null, key: object = {}) => {
    const { service } = newService();
    service.client = { signalRepository: { lidMapping: { getPNForLID: async () => known } } };
    const message = { ...textMessage('LID1', 'uno'), key: { id: 'LID1', remoteJid: lid, fromMe: false, ...key } };
    await service.messageHandle['messages.upsert']({ messages: [message], type: 'notify' }, {});
    const [[bots]] = vi.mocked(chatbotController.emit).mock.calls;
    const announced = service.sendDataWebhook.mock.calls.find(([event]: [string]) => event === 'messages.upsert')[1];
    return { bots, announced };
  };

  it('when WhatsApp has told it before, and the chat and the webhook stay the same', async () => {
    const { bots, announced } = await receive(remoteJid.replace('@', ':3@'));
    expect(bots.msg.key).toMatchObject({ remoteJid: lid, remoteJidAlt: remoteJid });
    expect(bots.remoteJid).toBe(lid);
    expect(announced.key).not.toHaveProperty('remoteJidAlt');
  });

  it('also when somebody answers from Chatwoot', async () => {
    const { service } = newService();
    service.configService.get.mockImplementation((key: string) =>
      key === 'CHATWOOT' ? { ENABLED: true } : (config[key] ?? {}),
    );
    service.localChatwoot = { enabled: true };
    service.client = { signalRepository: { lidMapping: { getPNForLID: async () => remoteJid } } };
    const sent = { ...textMessage('SENT1', 'uno'), key: { id: 'SENT1', remoteJid: lid, fromMe: true } };
    await service.recordAcceptedMessage(sent, true);
    const [[bots]] = vi.mocked(chatbotController.emit).mock.calls;
    expect(bots).toMatchObject({ remoteJid: lid, msg: { key: { remoteJid: lid, remoteJidAlt: remoteJid } } });
  });

  describe('and the LID of who writes from a number', () => {
    const write = async (key: object, known: string | null = lid.replace('@', ':3@')) => {
      const { service } = newService();
      const getLIDForPN = vi.fn(async (_phone: string, _options?: object) => known);
      service.client = { signalRepository: { lidMapping: { getLIDForPN } } };
      const message = { ...textMessage('PN1', 'uno'), key: { ...textMessage('PN1', '').key, ...key } };
      await service.messageHandle['messages.upsert']({ messages: [message], type: 'notify' }, {});
      const [[{ msg }]] = vi.mocked(chatbotController.emit).mock.calls as any;
      const announced = service.sendDataWebhook.mock.calls.find(([event]: [string]) => event === 'messages.upsert')[1];
      return { msg, announced, options: getLIDForPN.mock.calls.map(([, options]) => options) };
    };

    it('when it is known here, without asking WhatsApp, and the webhook stays the same', async () => {
      const { msg, announced, options } = await write({});
      expect(msg.key).toMatchObject({ remoteJid, remoteJidAlt: lid });
      expect(options).toContainEqual({ useUSync: false });
      expect(announced.key).not.toHaveProperty('remoteJidAlt');
    });

    it('or nothing when it is not', async () => {
      expect((await write({}, null)).msg.key).not.toHaveProperty('remoteJidAlt');
    });

    it('but not in a group', async () => {
      const { msg } = await write({ remoteJid: '1-2@g.us', participant: remoteJid });
      expect(msg.key).not.toHaveProperty('remoteJidAlt');
    });
  });

  it('or nothing when nobody knows it', async () => {
    const { bots } = await receive(null);
    expect(bots.msg.key).toEqual({ id: 'LID1', remoteJid: lid, fromMe: false });
  });

  it('as before when it comes with the message', async () => {
    const { bots } = await receive(null, { remoteJidAlt: remoteJid });
    expect(bots).toMatchObject({ remoteJid, msg: { key: { remoteJid, remoteJidAlt: lid } } });
  });
});

describe('history sync saves what it can when a batch is refused', () => {
  it('falls back to one message at a time and loses only the bad one', async () => {
    const { service, prismaRepository } = newService();
    prismaRepository.message.createMany.mockImplementation(async ({ data }: { data: any[] }) => {
      if (data.some((m) => !m.messageType)) throw new Error('Argument `messageType` is missing.');
      return { count: data.length };
    });
    const batch = [
      { key: { id: 'H1' }, messageType: 'conversation' },
      { key: { id: 'H2' } },
      { key: { id: 'H3' }, messageType: 'imageMessage' },
    ];

    const confirmed = new Set<string>();
    const failed = await service.saveHistoryMessages(batch, confirmed);
    expect([...confirmed]).toEqual(['H1', 'H3']);

    expect(failed).toBe(1);
    const saved = prismaRepository.message.createMany.mock.calls
      .map(([args]: [{ data: any[] }]) => args.data)
      .filter((data: any[]) => data.length === 1 && data[0].messageType)
      .map((data: any[]) => data[0].key.id);
    expect(saved).toEqual(['H1', 'H3']);
  });

  it('does not try message by message when the database is down', async () => {
    const { service, prismaRepository } = newService();
    const down = Object.assign(new Error("Can't reach database server at `db:5432`"), { code: 'P1001' });
    prismaRepository.message.createMany.mockRejectedValue(down);
    const batch = Array.from({ length: 5000 }, (_, i) => ({ key: { id: `H${i}` }, messageType: 'conversation' }));

    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(400000);
    const failed = await service.saveHistoryMessages(batch);
    clock.mockRestore();
    expect(failed).toBe(5000);
    expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(1);
    expect(service.logger.error).toHaveBeenCalledTimes(1);
  });

  it('resumes at the failed row after a transient pool outage', async () => {
    const { service, prismaRepository } = newService();
    const down = Object.assign(new Error('Timed out fetching a new connection from the connection pool.'), {
      code: 'P2024',
    });
    prismaRepository.message.createMany
      .mockRejectedValueOnce(new Error('Argument `messageType` is missing.'))
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(down);
    const batch = Array.from({ length: 100 }, (_, i) => ({ key: { id: `H${i}` }, messageType: 'conversation' }));

    const failed = await service.saveHistoryMessages(batch);

    expect(failed).toBe(0);
    expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(102);
  });

  it('stops after too many failures in a row, and logs only a few of them', async () => {
    const { service, prismaRepository } = newService();
    prismaRepository.message.createMany.mockRejectedValue(new Error('Argument `messageType` is missing.'));
    const batch = Array.from({ length: 5000 }, (_, i) => ({ key: { id: `H${i}` } }));

    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(400000);
    const failed = await service.saveHistoryMessages(batch);
    clock.mockRestore();
    expect(failed).toBe(5000);
    // One query for the batch and 20 single tries, not 5000.
    expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(21);
    expect(service.logger.error.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('logs only the short reason of a database error, never the message text or the number', async () => {
    const { service, prismaRepository } = newService();
    const prismaMessage = [
      'Invalid `prisma.message.createMany()` invocation:',
      '{ data: [ { key: { remoteJid: "' + remoteJid + '" }, message: { conversation: "secret plans" } } ] }',
      'Argument `messageType` is missing.',
    ].join('\n');
    prismaRepository.message.createMany.mockImplementation(async ({ data }: { data: any[] }) => {
      if (data.some((m) => !m.messageType))
        throw Object.assign(new Error(prismaMessage), { name: 'PrismaClientValidationError' });
      return { count: data.length };
    });

    await service.saveHistoryMessages([{ key: { id: 'H1' } }, { key: { id: 'H2' }, messageType: 'conversation' }]);

    const logged = JSON.stringify([...service.logger.warn.mock.calls, ...service.logger.error.mock.calls]);
    expect(logged).toContain('PrismaClientValidationError: Argument `messageType` is missing.');
    expect(logged).not.toContain('secret plans');
    expect(logged).not.toContain(remoteJid.split('@')[0]);
  });

  it.each(['P2024', 'P1008'])(
    'tries one by one when a big batch runs out of time or connections (%s), instead of losing it',
    async (code) => {
      const { service, prismaRepository } = newService();
      const busy = Object.assign(new Error('Timed out fetching a new connection from the connection pool.'), { code });
      prismaRepository.message.createMany.mockImplementation(async ({ data }: { data: any[] }) => {
        if (data.length > 1) throw busy;
        return { count: 1 };
      });
      const batch = Array.from({ length: 50 }, (_, i) => ({ key: { id: `H${i}` }, messageType: 'conversation' }));

      const failed = await service.saveHistoryMessages(batch);

      expect(failed).toBe(0);
      expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(51);
    },
  );

  it('starts counting failures in a row again after a message is saved', async () => {
    const { service, prismaRepository } = newService();
    let single = 0;
    prismaRepository.message.createMany.mockImplementation(async ({ data }: { data: any[] }) => {
      if (data.length > 1) throw new Error('Argument `messageType` is missing.');
      // 19 failures, then one saved, over and over: never 20 in a row.
      if (single++ % 20 !== 19) throw new Error('Argument `messageType` is missing.');
      return { count: 1 };
    });
    const batch = Array.from({ length: 100 }, (_, i) => ({ key: { id: `H${i}` }, messageType: 'conversation' }));

    const failed = await service.saveHistoryMessages(batch);

    expect(failed).toBe(95);
    expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(101);
  });

  it('logs five failures and then the total of the batch', async () => {
    const { service, prismaRepository } = newService();
    prismaRepository.message.createMany.mockImplementation(async ({ data }: { data: any[] }) => {
      if (data.some((m) => !m.messageType)) throw new Error('Argument `messageType` is missing.');
      return { count: data.length };
    });
    const batch = Array.from({ length: 10 }, (_, i) => ({
      key: { id: `H${i}` },
      ...(i < 7 ? {} : { messageType: 'conversation' }),
    }));

    const failed = await service.saveHistoryMessages(batch);

    expect(failed).toBe(7);
    const errors = service.logger.error.mock.calls.map(([line]: [any[]]) => line);
    expect(errors.filter((line: any[]) => line[0] === 'History sync: message not saved')).toHaveLength(5);
    expect(errors).toContainEqual(['History sync: messages not saved in this batch', 7]);
  });

  it('saves a clean batch in a single query', async () => {
    const { service, prismaRepository } = newService();

    const failed = await service.saveHistoryMessages([{ key: { id: 'H1' }, messageType: 'conversation' }]);

    expect(failed).toBe(0);
    expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(1);
  });
});

describe('the outer catches log only the short reason', () => {
  const prismaError = () =>
    Object.assign(
      new Error(
        'Invalid `prisma.chat.findMany()` invocation:\n{ remoteJid: "' +
          remoteJid +
          '", text: "secret plans" }\nServer has closed the connection.',
      ),
      { name: 'PrismaClientUnknownRequestError' },
    );

  it('in the history sync', async () => {
    const { service, prismaRepository } = newService();
    prismaRepository.chat.findMany.mockRejectedValueOnce(prismaError());

    await service.messageHandle['messaging-history.set']({ messages: [], chats: [], contacts: [], progress: 10 });

    expect(service.logger.error).toHaveBeenCalledWith([
      'History sync failed',
      'PrismaClientUnknownRequestError: Server has closed the connection.',
    ]);
    const logged = JSON.stringify(service.logger.error.mock.calls);
    expect(logged).not.toContain('secret plans');
    expect(logged).not.toContain(remoteJid.split('@')[0]);
  });

  it('in messages.upsert', async () => {
    const { service } = newService();
    const messages = {
      [Symbol.iterator]() {
        throw prismaError();
      },
    };

    await service.messageHandle['messages.upsert']({ messages, type: 'notify' }, {});

    expect(service.logger.error).toHaveBeenCalledWith([
      'Message upsert failed',
      'PrismaClientUnknownRequestError: Server has closed the connection.',
    ]);
    const logged = JSON.stringify(service.logger.error.mock.calls);
    expect(logged).not.toContain('secret plans');
    expect(logged).not.toContain(remoteJid.split('@')[0]);
  });
});

describe('history sync does not save the same message twice in one process', () => {
  it('deduplicates within and across later batches even beyond the Chatwoot import window', async () => {
    const { service, prismaRepository } = newService();
    service.instance.name = 'later-batches';
    service.configService.get.mockImplementation((key: string) =>
      key === 'CHATWOOT' ? { ENABLED: true } : (config[key] ?? {}),
    );
    const receive = (id: string) =>
      service.messageHandle['messaging-history.set']({
        messages: [textMessage(id, 'one'), textMessage(id, 'two')],
        chats: [],
        contacts: [],
        syncType: 6,
      });
    await receive('first');
    await receive('second');
    await receive('second');
    const ids = prismaRepository.message.createMany.mock.calls.flatMap(([args]) => args.data.map((m) => m.key.id));
    expect(ids).toEqual(['first', 'second']);
  });

  it('skips a message that an earlier batch already saved (a repeated on-demand answer)', async () => {
    const { service, prismaRepository } = newService();
    service.instance.name = 'dedupe-test';
    prismaRepository.message.createMany.mockImplementation(async ({ data }: { data: any[] }) => ({
      count: data.length,
    }));
    const batch = () => ({ messages: [textMessage('OD1', 'uno')], chats: [], contacts: [], syncType: 6 });

    await service.messageHandle['messaging-history.set'](batch());
    await service.messageHandle['messaging-history.set'](batch());

    const savedIds = prismaRepository.message.createMany.mock.calls.flatMap(([args]: [{ data: any[] }]) =>
      args.data.map((m) => m.key.id),
    );
    expect(savedIds).toEqual(['OD1']);
  });
});

describe('history sections fail independently', () => {
  it('defaults null chat counts and saves the message even if chat and contact writes fail', async () => {
    const { service, prismaRepository } = newService();
    service.instance.name = 'history-null-count';
    service.configService.get.mockImplementation((key: string) =>
      key === 'DATABASE' ? { SAVE_DATA: { HISTORIC: true, CONTACTS: true } } : (config[key] ?? {}),
    );
    prismaRepository.chat.createMany.mockRejectedValue(new Error('chat refused'));
    prismaRepository.contact.createMany.mockRejectedValue(new Error('contact refused'));
    await service.messageHandle['messaging-history.set']({
      chats: [null, { id: null }, { id: remoteJid, name: null, unreadCount: null }],
      contacts: [null, { id: null }, { id: remoteJid, name: 'synthetic', phoneNumber: null }],
      messages: [textMessage('survivor', 'synthetic')],
    });
    expect(prismaRepository.chat.createMany.mock.calls[0][0].data).toEqual([
      { instanceId: 'instance-id', remoteJid, name: null, unreadMessages: 0 },
    ]);
    expect(prismaRepository.chat.createMany).toHaveBeenCalledTimes(2);
    expect(prismaRepository.contact.createMany).toHaveBeenCalledOnce();
    expect(prismaRepository.message.createMany.mock.calls[0][0].data[0].key.id).toBe('survivor');
  });

  it('keeps processing messages if looking up chats fails', async () => {
    const { service, prismaRepository } = newService();
    service.instance.name = 'history-read-failure';
    prismaRepository.chat.findMany.mockRejectedValueOnce(new Error('read failed'));
    await service.messageHandle['messaging-history.set']({
      chats: [{ id: remoteJid }],
      contacts: null,
      messages: [textMessage('survives-read', 'synthetic')],
    });
    expect(prismaRepository.message.createMany.mock.calls[0][0].data[0].key.id).toBe('survives-read');
  });

  it('counts contentless stubs separately from missing metadata without logging message details', async () => {
    const { service, prismaRepository } = newService();
    service.instance.name = 'history-empty';
    await service.messageHandle['messaging-history.set']({
      chats: null,
      contacts: null,
      messages: [
        null,
        ...[1, 2, 3, 27].map((messageStubType) => ({
          messageStubType,
          message: null,
          messageStubParameters: ['private'],
        })),
        { ...textMessage('no-key', 'private'), key: null },
        { ...textMessage('no-date', 'private'), messageTimestamp: null },
        textMessage('valid', 'synthetic'),
      ],
    });
    expect(service.logger.warn).toHaveBeenCalledWith([
      'History sync skipped records',
      { revoked: 1, ciphertext: 1, unsupported: 1, stub: 1, empty: 1, missingKey: 1, missingTimestamp: 1 },
    ]);
    expect(JSON.stringify(service.logger.warn.mock.calls)).not.toContain('private');
    expect(prismaRepository.message.createMany.mock.calls[0][0].data).toHaveLength(1);
  });
});

it('accounts for concurrent repeated history and malformed messages across equal progress', async () => {
  const { service, prismaRepository } = newService();
  prismaRepository.message.createMany.mockResolvedValue({ count: 1 });
  const ingest = service.messageHandle['messaging-history.set'];
  const batch = () => ({ progress: 50, messages: [textMessage('unique-repeat', 'test'), null] });
  await Promise.all([ingest(batch()), ingest(batch())]);
  expect(service.historyStatus).toMatchObject({ received: 4, saved: 1, discarded: 3, pending: 0, errors: 0 });
  expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(1);
});

it('reloads persisted IDs after restart and isolates a recreated instance with the same name', async () => {
  const first = newService();
  const restarted = newService();
  const recreated = newService();
  recreated.service.instanceId = 'new-id';
  const ingest = ({ service }: ReturnType<typeof newService>) =>
    service.messageHandle['messaging-history.set']({ messages: [textMessage('shared-id', 'test')] });
  await ingest(first);
  restarted.prismaRepository.message.findMany.mockResolvedValueOnce([{ key: { id: 'shared-id' } }]);
  await ingest(restarted);
  expect(restarted.prismaRepository.message.createMany).not.toHaveBeenCalled();
  recreated.prismaRepository.message.findMany.mockRejectedValueOnce(
    Object.assign(new Error('down'), { code: 'P1001' }),
  );
  await ingest(recreated);
  expect(recreated.prismaRepository.message.findMany).toHaveBeenCalledTimes(2);
  expect(recreated.prismaRepository.message.createMany).toHaveBeenCalledTimes(1);
});

it('recovers the same batch after a database outage', async () => {
  const { service, prismaRepository } = newService();
  prismaRepository.message.createMany.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'P1001' }));
  expect(await service.saveHistoryMessages([{ key: { id: 'recover' } }])).toBe(0);
});

it.each([true, false])('stores overlapping live and history once (live first %s)', async (liveFirst) => {
  const { service, prismaRepository } = newService();
  const history = (id: string) =>
    service.messageHandle['messaging-history.set']({ messages: [textMessage(id, 'test')] });
  const live = () =>
    service.messageHandle['messages.upsert']({ messages: [textMessage('both', 'test')], type: 'notify' }, {});
  await history('seed');
  if (liveFirst) await live();
  await history('both');
  if (!liveFirst) {
    prismaRepository.message.findFirst.mockResolvedValueOnce({ id: 'existing', messageTimestamp: 1700000000 });
    await live();
  }
  expect(service.sendDataWebhook.mock.calls.some(([event]) => event === 'messages.upsert')).toBe(true);
  expect(
    prismaRepository.message.createMany.mock.calls.length + prismaRepository.message.create.mock.calls.length,
  ).toBe(2);
});

it('releases idle history IDs and checks persisted history before a late live event', async () => {
  const { service, prismaRepository } = newService();
  vi.useFakeTimers();
  try {
    await service.messageHandle['messaging-history.set']({ messages: [textMessage('late', 'test')] });
    expect(service.historyIds.has('late')).toBe(true);
    await vi.advanceTimersByTimeAsync(31000);
    expect(service.historyIds).toBeUndefined();
    prismaRepository.message.findFirst.mockResolvedValue({ id: 'existing' });
    await service.messageHandle['messages.upsert']({ messages: [textMessage('late', 'test')], type: 'notify' }, {});
    expect(prismaRepository.message.create).not.toHaveBeenCalled();
    expect(prismaRepository.message.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ instanceId: service.instanceId }) }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it('reconciles an ambiguous batch commit before falling back to individual writes', async () => {
  const { service, prismaRepository } = newService();
  prismaRepository.message.createMany.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'P1008' }));
  prismaRepository.message.findMany.mockResolvedValueOnce([{ key: { id: 'confirmed' } }]);
  const saved = new Set<string>();
  expect(await service.saveHistoryMessages([{ key: { id: 'confirmed' } }], saved)).toBe(0);
  expect(saved.has('confirmed')).toBe(true);
  expect(prismaRepository.message.createMany).toHaveBeenCalledTimes(1);
});
