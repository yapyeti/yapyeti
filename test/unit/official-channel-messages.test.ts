import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));
vi.mock('@api/integrations/storage/s3/libs/minio.server', () => ({
  uploadFile: vi.fn(),
  getObjectUrl: async () => 'https://files.example.test/file',
}));

import { EvolutionController } from '@api/integrations/channel/evolution/evolution.controller';
import { EvolutionStartupService } from '@api/integrations/channel/evolution/evolution.channel.service';
import { EvoHubStartupService } from '@api/integrations/channel/evohub/evohub.startup.service';
import { MetaController } from '@api/integrations/channel/meta/meta.controller';
import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';
import { uploadFile } from '@api/integrations/storage/s3/libs/minio.server';
import { chatbotController } from '@api/server.module';
import { Events } from '@api/types/wa.types';
import { configService, Database } from '@config/env.config';
import { getConversationMessage } from '@utils/getConversationMessage';
import axios from 'axios';

afterEach(() => vi.clearAllMocks());

const from = ['346', '00000001'].join('');
const metadata = { phone_number_id: '1' };
const incoming = (type: string, content: any, id = 'wamid.1') => ({
  metadata,
  messages: [{ id, from, type, timestamp: '1', [type]: content }],
});

function setup({ s3 = {}, webhook = {}, openai = {}, chatwoot, Service = BusinessStartupService }: any = {}) {
  const rows: any[] = [];
  const updates: any[] = [];
  const config: Record<string, object> = { S3: s3, OPENAI: openai, CHATWOOT: { ENABLED: !!chatwoot } };
  const logger = { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const prismaRepository = {
    contact: { findFirst: vi.fn(async (): Promise<any> => null), create: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    message: {
      findFirst: vi.fn(async ({ where, include }: any) => {
        const filters: any[] = [where, ...(where.AND ?? [])].filter(({ key }) => key);
        const row = rows.find(
          (stored) =>
            (stored.instanceId ?? 'instance-id') === where.instanceId &&
            filters.every(({ key }) => stored.key[[key.path].flat()[0].replace('$.', '')] === key.equals),
        );
        const id = row?.key.id;
        const status = include?.MessageUpdate.where.status;
        return row ? { ...row, MessageUpdate: updates.filter((u) => u.keyId === id && u.status === status) } : null;
      }),
      create: vi.fn(async ({ data }: any) => {
        const row = structuredClone({ id: `db-${rows.length + 1}`, ...data });
        rows.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) =>
        Object.assign(
          rows.find((row) => row.id === where.id),
          data,
        ),
      ),
    },
    media: { create: vi.fn() },
    messageUpdate: { create: vi.fn(async ({ data }: any): Promise<any> => updates.push(data)) },
    // Without a secret of its own.
    instance: {
      findFirst: vi.fn(async ({ where }: any): Promise<any> =>
        where.webhookSecret ? null : { id: 'instance-id', name: 'cloud' },
      ),
    },
    openaiSetting: { findFirst: vi.fn(async () => ({ openaiCredsId: 'c', speechToText: true })) },
    chat: { findFirst: vi.fn(), create: vi.fn() },
    webhook: { findUnique: vi.fn(async (): Promise<any> => null) },
  };
  const service: any = Object.create(Service.prototype);
  Object.assign(service, {
    instance: { name: 'cloud', id: 'instance-id' },
    instanceId: 'instance-id',
    logger,
    configService: { get: (key: string) => config[key] ?? {} },
    localSettings: {},
    localWebhook: webhook,
    localChatwoot: { enabled: !!chatwoot },
    chatwootService: { eventWhatsapp: vi.fn(async () => chatwoot) },
    fetchMediaFromGraph: vi.fn(async () => ({
      result: { data: { mime_type: 'image/jpeg' }, headers: {} },
      buffer: { data: Buffer.from('file') },
    })),
    downloadMediaMessage: vi.fn(async () => Buffer.from('file')),
    sendDataWebhook: vi.fn(),
    loadChatwoot: vi.fn(async () => undefined),
    findSettings: vi.fn(async () => null),
    prismaRepository,
  });
  const announced = (event = Events.MESSAGES_UPSERT) =>
    service.sendDataWebhook.mock.calls.filter(([name]: any) => name === event).map(([, data]: any) => data);
  const monitor: any = { waInstances: { cloud: service }, isLoading: false };
  return { service, rows, updates, prisma: prismaRepository, logger, announced, monitor };
}

describe('what a contact sends to an official channel is stored', () => {
  const file = { id: 'media-1', mime_type: 'image/jpeg' };

  it.each([
    ['image', BusinessStartupService],
    ['video', BusinessStartupService],
    ['audio', BusinessStartupService],
    ['document', BusinessStartupService],
    ['sticker', BusinessStartupService],
    ['image', EvoHubStartupService],
  ])('%s without S3, once', async (type, Service) => {
    const { service, rows, announced } = setup({ Service });
    await service.messageHandle(incoming(type, file), {}, {});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: { id: 'wamid.1' }, messageType: `${type}Message` });
    expect(rows[0].message[`${type}Message`]).toMatchObject(file);
    expect(announced()).toHaveLength(1);
  });

  it('a file that S3 keeps is stored once, with its media', async () => {
    const { service, rows, prisma, announced } = setup({ s3: { ENABLE: true } });
    await service.messageHandle(incoming('image', file), {}, {});
    expect(rows).toHaveLength(1);
    expect(prisma.media.create.mock.calls[0][0].data).toMatchObject({ messageId: 'db-1', type: 'image' });
    expect(announced()[0].message.mediaUrl).toBe('https://files.example.test/file');
  });

  it('a file that cannot be downloaded for S3 leaves the message', async () => {
    const { service, rows, announced } = setup({ s3: { ENABLE: true } });
    service.fetchMediaFromGraph.mockRejectedValue(new Error('gone'));
    await service.messageHandle(incoming('image', file), {}, {});
    expect(rows).toHaveLength(1);
    expect(announced()).toHaveLength(1);
  });

  it('the base64 of the webhook does not end up in the database', async () => {
    const { service, rows, announced } = setup({ webhook: { enabled: true, webhookBase64: true } });
    await service.messageHandle(incoming('image', file), {}, {});
    expect(announced()[0].message.base64).toBe(Buffer.from('file').toString('base64'));
    expect(rows[0].message).not.toHaveProperty('base64');
  });

  it('the webhook of the instance says if the file goes inside', async () => {
    const { service, prisma, announced } = setup();
    const receive = (id: string) =>
      service.connectToWhatsapp({ entry: [{ changes: [{ value: incoming('image', file, id) }] }] });
    await receive('wamid.1');
    prisma.webhook.findUnique.mockResolvedValue({ enabled: true, webhookBase64: true });
    await receive('wamid.2');
    const inside = Buffer.from('file').toString('base64');
    expect(announced().map(({ message }: any) => message.base64)).toEqual([undefined, inside]);
  });

  it.each([
    ['S3', { ENABLE: true }, { mediaUrl: 'https://files.example.test/file' }],
    ['no S3', {}, {}],
  ])('the stored message has its file and its transcription, not its base64 (%s)', async (_name, s3, extra) => {
    const webhook = { enabled: true, webhookBase64: true };
    const { service, rows, announced } = setup({ s3, webhook, openai: { ENABLED: true } });
    service.openaiService = { speechToText: async () => 'hola' };
    await service.messageHandle(incoming('audio', file), {}, {});
    const { base64, ...message } = announced()[0].message;
    expect(base64).toBeTruthy();
    expect(message).toMatchObject({ ...extra, speechToText: '[audio] hola' });
    expect(JSON.parse(JSON.stringify(rows[0].message))).toEqual(JSON.parse(JSON.stringify(message)));
    expect(rows[0].message.base64).toBeUndefined();
  });

  it('a text keeps its Chatwoot conversation', async () => {
    const { service, rows } = setup({ chatwoot: { id: 5, inbox_id: 6, conversation_id: 7 } });
    await service.messageHandle(incoming('text', { body: 'hola' }), {}, {});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ chatwootMessageId: 5, chatwootInboxId: 6, chatwootConversationId: 7 });
  });

  it('a video that S3 does not keep arrives without being uploaded', async () => {
    const { service, rows, prisma, announced } = setup({ s3: { ENABLE: true, SAVE_VIDEO: false } });
    await service.messageHandle(incoming('video', { ...file, caption: 'mira' }), {}, {});
    expect(rows).toHaveLength(1);
    expect(announced()[0].message.videoMessage.caption).toBe('mira');
    expect(chatbotController.emit).toHaveBeenCalledTimes(1);
    expect(service.fetchMediaFromGraph).not.toHaveBeenCalled();
    expect(prisma.media.create).not.toHaveBeenCalled();
  });

  it('a video that S3 keeps is still uploaded', async () => {
    const { service, prisma } = setup({ s3: { ENABLE: true, SAVE_VIDEO: true } });
    await service.messageHandle(incoming('video', file), {}, {});
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(prisma.media.create).toHaveBeenCalledTimes(1);
  });

  it('a file that cannot be downloaded for the webhook does not stop the message', async () => {
    const { service, rows, announced } = setup({ webhook: { enabled: true, webhookBase64: true } });
    service.downloadMediaMessage.mockRejectedValue(new Error('gone'));
    await service.messageHandle(incoming('audio', file), {}, {});
    expect(rows).toHaveLength(1);
    expect(announced()).toHaveLength(1);
  });

  it('what the database refuses is still announced', async () => {
    const { service, prisma, announced } = setup();
    prisma.message.create.mockRejectedValue(Object.assign(new Error('too long'), { code: 'P2000' }));
    await service.messageHandle(incoming('text', { body: 'hola' }), {}, {});
    expect(announced()).toHaveLength(1);
    expect(chatbotController.emit).toHaveBeenCalledTimes(1);
  });
});

describe('the contact who writes', () => {
  // As Prisma does: a query that nobody awaits is never sent.
  const lazy = (run: () => any) => ({ then: (done: any, failed: any) => Promise.resolve().then(run).then(done, failed) });
  const text = { ...incoming('text', { body: 'hola' }), contacts: [{ wa_id: from, profile: { name: 'Ana' } }] };
  const contact = { remoteJid: `${from}@s.whatsapp.net`, pushName: 'Ana', instanceId: 'instance-id' };

  it('is stored the first time', async () => {
    const { service, prisma, announced } = setup();
    const stored: any[] = [];
    prisma.contact.upsert.mockImplementation(({ create }: any) => lazy(() => stored.push(create)));
    await service.messageHandle(text, {}, {});
    expect(stored).toEqual([contact]);
    expect(announced(Events.CONTACTS_UPSERT)).toEqual([contact]);
  });

  it('is new only once in a batch', async () => {
    const { service, prisma, announced } = setup();
    const stored: any[] = [];
    prisma.contact.findFirst.mockImplementation(async () => stored[0] ?? null);
    prisma.contact.upsert.mockImplementation(async ({ create }: any) => stored.push(create));
    // As the controller does: both are stored before either is announced.
    const tasks: any[] = [];
    for (const id of ['a', 'b']) {
      await service.messageHandle({ ...text, messages: [{ ...text.messages[0], id }] }, {}, {}, (task: any) => tasks.push(task));
    }
    for (const task of tasks) await task();
    expect(announced(Events.CONTACTS_UPSERT)).toEqual([contact]);
    expect(announced(Events.CONTACTS_UPDATE)).toEqual([contact]);
  });

  it('is updated the next times', async () => {
    const { service, prisma, announced } = setup();
    prisma.contact.findFirst.mockResolvedValue({ remoteJid: contact.remoteJid });
    await service.messageHandle(text, {}, {});
    expect(prisma.contact.upsert).not.toHaveBeenCalled();
    expect(prisma.contact.updateMany).toHaveBeenCalledTimes(1);
    expect(announced(Events.CONTACTS_UPDATE)).toEqual([contact]);
  });
});

describe('the statuses of a batch', () => {
  it.each([
    ['fails', () => Promise.reject(new Error('down'))],
    ['never answers', () => new Promise(() => undefined)],
  ])('are all stored when the webhookUrl of one %s', async (_case, answer) => {
    const { service, rows, prisma } = setup();
    for (const id of ['a', 'b']) rows.push({ id: `db-${id}`, key: { id }, webhookUrl: 'https://hook.example.test' });
    const post = vi.spyOn(axios, 'post').mockImplementation(answer as any);
    await service.messageHandle({ statuses: ['a', 'b'].map((id) => ({ id, status: 'read', recipient_id: from })) }, {}, {});
    expect(prisma.messageUpdate.create.mock.calls.map(([{ data }]: any) => data.keyId)).toEqual(['a', 'b']);
    await settle();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][2]).toMatchObject({ signal: expect.any(AbortSignal), maxContentLength: expect.any(Number) });
    post.mockRestore();
  });
});

describe('contact cards and form answers', () => {
  const card = (name: string, phones?: object[]) => ({ name: { formatted_name: name }, phones });
  const send = async (type: string, content: any) => {
    const { service, rows, announced } = setup();
    await service.messageHandle(incoming(type, content), {}, {});
    expect(rows).toHaveLength(1);
    expect(announced()).toHaveLength(1);
    return { ...rows[0], announced: announced()[0] };
  };

  it('two cards arrive in one message', async () => {
    const row = await send('contacts', [card('Ana', [{ phone: '+34 1', wa_id: '341' }]), card('Luz', [{ phone: '2' }])]);
    expect(row.messageType).toBe('contactsArrayMessage');
    const { displayName, contacts } = row.message.contactsArrayMessage;
    expect(displayName).toBe('2 contacts');
    expect(contacts.map((contact: any) => contact.displayName)).toEqual(['Ana', 'Luz']);
    expect(contacts[0].vcard).toContain('item1.TEL;waid=341:+34 1\n');
  });

  it('one card reads as before', async () => {
    const row = await send('contacts', [card('Ana', [{ phone: '+34 1', wa_id: '341' }])]);
    expect(row.messageType).toBe('contactMessage');
    expect(row.message.contactMessage).toEqual({
      displayName: 'Ana',
      vcard:
        'BEGIN:VCARD\nVERSION:3.0\nN:Ana\nFN:Ana\nitem1.TEL;waid=341:+34 1\nitem1.X-ABLabel:Celular\nEND:VCARD',
    });
  });

  it.each([[undefined], [[]], [[{}]]])('a card without a phone (%j) arrives', async (phones) => {
    const row = await send('contacts', [{ ...card('Ana', phones), emails: [], urls: [], org: {} }]);
    expect(row.message.contactMessage.vcard).toBe('BEGIN:VCARD\nVERSION:3.0\nN:Ana\nFN:Ana\nEND:VCARD');
  });

  it('the answer to a form keeps what the person filled in', async () => {
    const response_json = '{"day":"monday"}';
    const row = await send('interactive', { type: 'nfm_reply', nfm_reply: { name: 'flow', body: 'Sent', response_json } });
    const answer = { name: 'flow', paramsJson: response_json };
    expect(row.message.interactiveResponseMessage.nativeFlowResponseMessage).toEqual(answer);
    expect(row.announced.message.interactiveResponseMessage.nativeFlowResponseMessage).toEqual(answer);
    // What the bots and Chatwoot read as the text of the person.
    expect(row.message.conversation).toBeUndefined();
    expect(getConversationMessage(row.announced)).toBe('');
    const button = await send('interactive', { type: 'button_reply', button_reply: { id: 'a', title: 'Yes' } });
    expect(button.message.conversation).toBe('Yes');
    expect(button.announced.message.interactiveReply).toMatchObject({ id: 'a', title: 'Yes' });
    expect(getConversationMessage(button.announced)).toBe('Yes');
  });
});

describe('a file sent by its address', () => {
  // Never ends, as an address that wants to fill the memory.
  const endless = createServer((_, res) => {
    const timer = setInterval(() => res.write(Buffer.alloc(8 * 1024 * 1024)), 1);
    res.on('close', () => clearInterval(timer));
  });
  let url: string;
  beforeAll(async () => {
    await once(endless.listen(0, '127.0.0.1'), 'listening');
    url = `http://127.0.0.1:${(endless.address() as AddressInfo).port}/file.bin`;
  });
  afterAll(() => {
    endless.closeAllConnections();
    endless.close();
  });

  it.each([
    ['Cloud API', BusinessStartupService],
    ['EvoHub', EvoHubStartupService],
  ])('%s: has a limit of size and of time', async (_case, Service) => {
    const { service } = setup({ Service });
    // isURL does not take a host without a domain: the download goes to the local server.
    const get = axios.get;
    const asked = vi.spyOn(axios, 'get').mockImplementation((_, config) =>
      get(url, { ...config, httpAgent: undefined, httpsAgent: undefined }),
    );
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { id: 'media' } });
    const media = { media: 'https://files.example.test/file.bin', mimetype: 'application/pdf' };

    // The exceptions of the API are thrown by their constructor, as plain objects.
    await expect(service.getIdMedia(media)).rejects.toMatchObject({
      message: [expect.stringContaining('maxContentLength')],
    });
    expect(post).not.toHaveBeenCalled();
    expect(asked.mock.calls[0][1]).toMatchObject({ signal: expect.any(AbortSignal) });
    vi.restoreAllMocks();
  });
});

describe.each([
  ['Cloud API', BusinessStartupService],
  ['EvoHub', EvoHubStartupService],
])('%s: the files that a contact sends', (_case, Service) => {
  // The two real downloads, against a local server.
  const downloads = (base: string): [string, (id: any) => Promise<any>][] => {
    const { service } = setup({ Service });
    service.token = 'token';
    service.configService = { get: () => ({ URL: base, VERSION: 'v1' }) };
    const { downloadMediaMessage, fetchMediaFromGraph } = Service.prototype as any;
    return [
      ['downloadMediaMessage', (id) => downloadMediaMessage.call(service, { type: 'image', image: { id } })],
      ['fetchMediaFromGraph', (id) => fetchMediaFromGraph.call(service, id)],
    ];
  };

  it('are only asked for with an identifier', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { url: 'https://files.example.test/file' } });
    for (const [, download] of downloads('https://graph.example.test')) {
      for (const id of ['../other', '..', '.', 'a/b', 'a?b=c', 'a#b', 'a..b', 'a%2Fb', 'a\\b', 'a\n', '', undefined, { a: 1 }]) {
        await expect(download(id)).rejects.toThrow('media identifier');
      }
      expect(get).not.toHaveBeenCalled();

      for (const id of ['1234567890', 'media-1', 'wamid.HBg_x==']) {
        await download(id);
        expect(get.mock.calls[0][0]).toMatch(new RegExp(`^https://graph\\.example\\.test/(v1|meta)/${id}$`));
        get.mockClear();
      }
    }
    get.mockRestore();
  });

  // `silent` never says where the file is, `stalled` never ends its file and `endless` sends more than the limit.
  const server = createServer((req, res) => {
    const name = req.url!.split('/').pop()!;
    if (req.url!.startsWith('/file/')) {
      res.write('x');
      // It stops there, so that without the limit the test fails instead of filling the memory.
      if (name === 'endless') for (let i = 0; i < 15; i++) res.write(Buffer.alloc(8 * 1024 * 1024));
    } else if (name !== 'silent') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ url: `${base()}/file/${name}` }));
    }
  });
  const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  beforeAll(async () => void (await once(server.listen(0, '127.0.0.1'), 'listening')));
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it.each(['downloadMediaMessage', 'fetchMediaFromGraph'])('%s: have a limit of size', async (name) => {
    const download = new Map(downloads(base())).get(name)!;
    await expect(download('endless')).rejects.toThrow('maxContentLength');
  });

  it.each([
    ['downloadMediaMessage', 'silent'],
    ['downloadMediaMessage', 'stalled'],
    ['fetchMediaFromGraph', 'silent'],
    ['fetchMediaFromGraph', 'stalled'],
  ])('%s: have a limit of time (%s)', async (name, id) => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const asked = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(300));
    try {
      const download = new Map(downloads(base())).get(name)!;
      await expect(download(id)).rejects.toMatchObject({ code: 'ERR_CANCELED' });
      for (const [ms] of asked.mock.calls) expect(ms).toBe(120_000);
    } finally {
      asked.mockRestore();
    }
  });
});

const databaseDown = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('the answer to a webhook of Meta', () => {
  const message = (id: string, type: string, content: any) => ({ id, from, type, timestamp: '1', [type]: content });
  const cards = ['Ana', 'Luz'].map((name) => ({ name: { formatted_name: name }, phones: [{ phone: '1' }] }));
  const batch = {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata,
              messages: [
                message('photo', 'image', { id: 'media-1' }),
                message('cards', 'contacts', cards),
                message('text', 'text', { body: 'hola' }),
              ],
            },
          },
        ],
      },
    ],
  };
  const statuses = (...values: string[]) => ({
    ...batch,
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: { metadata, statuses: values.map((status) => ({ id: 'sent', status, recipient_id: from })) },
          },
        ],
      },
    ],
  });
  function channel(options?: any) {
    const all = setup(options);
    const controller = new MetaController(all.prisma as any, all.monitor);
    vi.spyOn((controller as any).logger, 'error').mockImplementation(() => undefined);
    const ids = () => all.rows.map((row) => row.key.id);
    const announcedIds = () => all.announced().map((data: any) => data.key.id);
    return { ...all, ids, announcedIds, receive: (data: any = batch) => controller.receiveWebhook(data) };
  }
  const three = ['photo', 'cards', 'text'];

  it('comes with the three messages of the batch stored, and the same batch again adds none', async () => {
    const { receive, ids, announcedIds } = channel();
    await expect(receive()).resolves.toEqual({ status: 'success' });
    expect(ids()).toEqual(three);
    await receive();
    await settle();
    expect(ids()).toEqual(three);
    expect(announcedIds()).toEqual(three);
  });

  it('the same batch twice at once is stored and announced once', async () => {
    const { receive, ids, announcedIds } = channel();
    await Promise.all([receive(), receive()]);
    await settle();
    expect(ids()).toEqual(three);
    expect(announcedIds()).toEqual(three);
  });

  it('asks for the batch again when one message could not be stored, and then nothing is repeated', async () => {
    const { receive, prisma, ids, announcedIds } = channel();
    const create = prisma.message.create.getMockImplementation()!;
    prisma.message.create.mockImplementationOnce(create).mockRejectedValueOnce(databaseDown());

    await expect(receive()).rejects.toMatchObject({ status: 503 });
    await settle();
    expect(ids()).toEqual(['photo', 'text']);
    expect(announcedIds()).toEqual(['photo', 'text']);

    await receive();
    await settle();
    expect(ids().sort()).toEqual([...three].sort());
    expect(announcedIds()).toEqual(['photo', 'text', 'cards']);
  });

  it.each([
    ['the instance', (all: any) => all.prisma.instance.findFirst],
    ['the contact', (all: any) => all.prisma.contact.findFirst],
    ['the message', (all: any) => all.prisma.message.findFirst],
    ['the settings', (all: any) => all.service.findSettings],
    ['Chatwoot', (all: any) => all.service.loadChatwoot],
  ])('asks for the batch again when the database does not answer about %s', async (_case, query) => {
    const all = channel();
    query(all).mockRejectedValueOnce(databaseDown());
    await expect(all.receive()).rejects.toMatchObject({ status: 503 });
    await all.receive();
    expect(all.ids().sort()).toEqual([...three].sort());
  });

  it('does not ask again for what the database will always refuse', async () => {
    const { receive, prisma, announcedIds } = channel();
    // PostgreSQL, and then the two forms of MySQL.
    for (const cause of [
      { originalCode: '22P05' },
      { originalCode: '3140', state: '22032' },
      { originalCode: '1366', state: 'HY000' },
    ]) {
      const refused = { code: 'P2039', meta: { driverAdapterError: { cause } } };
      prisma.message.create.mockRejectedValueOnce(Object.assign(new Error('refused'), refused));
    }
    await expect(receive()).resolves.toEqual({ status: 'success' });
    await settle();
    expect(announcedIds()).toEqual(three);
  });

  it('does not wait for the file, Chatwoot or the bots', async () => {
    const { receive, service, ids, announcedIds } = channel({ chatwoot: { id: 1 }, s3: { ENABLE: true } });
    service.fetchMediaFromGraph.mockReturnValue(new Promise(() => undefined));
    await receive();
    expect(ids()).toEqual(three);
    expect(announcedIds()).toEqual([]);
  });

  it('asks for it again while its instance is not loaded, unless it belongs to another client name', async () => {
    const { receive, monitor, prisma } = channel();
    const { CLIENT_NAME } = configService.get<Database>('DATABASE').CONNECTION;
    const savedBy = (clientName: string) =>
      prisma.instance.findFirst.mockResolvedValue({ id: 'instance-id', name: 'cloud', clientName });
    monitor.waInstances = {};

    savedBy(CLIENT_NAME);
    await expect(receive()).rejects.toMatchObject({ status: 503 });
    savedBy('another');
    await expect(receive()).resolves.toEqual({ status: 'success' });
    monitor.isLoading = true;
    await expect(receive()).rejects.toMatchObject({ status: 503 });
  });

  it('a status that did not get stored comes again, without repeating the others', async () => {
    const { receive, rows, updates, prisma, announced } = channel();
    rows.push({ id: 'db-sent', key: { id: 'sent' } });
    const create = prisma.messageUpdate.create.getMockImplementation()!;
    prisma.messageUpdate.create.mockImplementationOnce(create).mockRejectedValueOnce(databaseDown());

    await expect(receive(statuses('delivered', 'read'))).rejects.toMatchObject({ status: 503 });
    await receive(statuses('delivered', 'read'));
    await settle();
    expect(updates.map(({ status }) => status)).toEqual(['DELIVERED', 'READ']);
    expect(announced(Events.MESSAGES_UPDATE).map(({ status }: any) => status)).toEqual(['DELIVERED', 'READ']);
  });

  it('the same status twice at once is stored once', async () => {
    const { receive, rows, updates } = channel();
    rows.push({ id: 'db-sent', key: { id: 'sent' } });
    await Promise.all([receive(statuses('read')), receive(statuses('read'))]);
    expect(updates).toHaveLength(1);
  });

  it('the statuses of a message reach its webhookUrl in order', async () => {
    const { receive, rows } = channel();
    rows.push({ id: 'db-sent', key: { id: 'sent' }, webhookUrl: 'https://hook.example.test' });
    const arrived: string[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_, { status }: any) => {
      if (status === 'DELIVERED') await settle();
      arrived.push(status);
    });
    await receive(statuses('delivered', 'read'));
    await vi.waitFor(() => expect(arrived).toEqual(['DELIVERED', 'READ']));
    post.mockRestore();
  });

  it('a message with the id of another instance is not a repeated one', async () => {
    const { receive, rows } = channel();
    rows.push({ id: 'db-other', instanceId: 'other', key: { id: 'photo' } });
    await receive();
    expect(rows).toHaveLength(4);
  });

  it('messages without an id are all stored', async () => {
    const { receive, rows } = channel();
    const messages = [message(undefined as any, 'text', { body: 'a' }), message(undefined as any, 'text', { body: 'b' })];
    await receive({ ...batch, entry: [{ changes: [{ field: 'messages', value: { metadata, messages } }] }] });
    expect(rows).toHaveLength(2);
  });
});

describe('the answer to a webhook of the Evolution channel', () => {
  const remoteJid = `${from}@s.whatsapp.net`;
  const data = (extra: any = {}) => ({
    numberId: '1',
    key: { id: 'a', remoteJid, fromMe: false },
    pushName: 'Ana',
    message: { conversation: 'hola' },
    messageType: 'conversation',
    ...extra,
  });
  function channel(options?: any) {
    const all = setup({ Service: EvolutionStartupService, ...options });
    const controller = new EvolutionController(all.prisma as any, all.monitor);
    return { ...all, receive: (body: any = data()) => controller.receiveWebhook(body) };
  }

  const savedBy = (prisma: any, clientName: string) =>
    prisma.instance.findFirst.mockImplementation(async ({ where }: any) =>
      where.webhookSecret ? null : { id: 'instance-id', name: 'cloud', clientName },
    );

  describe('what is sent brings its file', () => {
    const media = Buffer.from('the file').toString('base64');
    const photo = { number: '2001', mediatype: 'image', media, mimetype: 'image/jpeg', caption: 'look' };
    const open = (options?: object, webhookBase64 = true) => {
      const all = channel(options);
      all.prisma.webhook.findUnique.mockResolvedValue({ enabled: true, webhookBase64 });
      return all;
    };
    const event = ({ announced }: any) => announced(Events.SEND_MESSAGE)[0].message;

    it('inside, if the webhook asks for it, and not in the database', async () => {
      const all = open();
      await all.service.mediaMessage(photo);
      const said = { caption: 'look', fileName: expect.stringMatching(/^image\.jpe?g$/), mimetype: 'image/jpeg' };
      expect(event(all)).toMatchObject({ ...said, base64: media });
      expect(all.rows[0].message).toMatchObject(said);
      expect(all.rows[0].message).not.toHaveProperty('base64');
    });

    it('nowhere if nobody asks for it, and the log says so', async () => {
      const all = open({}, false);
      await all.service.mediaMessage(photo);
      expect(event(all)).not.toHaveProperty('base64');
      expect(all.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/without its file/));
    });

    it('in S3, with its type', async () => {
      const all = open({ s3: { ENABLE: true } });
      await all.service.mediaMessage(photo);
      const [name, buffer, , headers] = vi.mocked(uploadFile).mock.calls[0];
      expect([name, buffer.toString(), headers]).toEqual([
        expect.stringMatching(/\.jpe?g$/),
        'the file',
        { 'Content-Type': 'image/jpeg' },
      ]);
      expect(event(all)).toMatchObject({ mediaUrl: 'https://files.example.test/file' });
      expect(event(all)).not.toHaveProperty('base64');
    });

    it('by its address, and nothing is uploaded', async () => {
      const all = open({ s3: { ENABLE: true } });
      const url = 'https://example.com/one.ogg';
      await all.service.mediaMessage({ ...photo, media: url });
      await all.service.mediaMessage({ number: '2001', mediatype: 'audio', media: url });
      await all.service.audioWhatsapp({ number: '2001', audio: url });
      expect(all.announced(Events.SEND_MESSAGE).map(({ message }: any) => message.mediaUrl)).toEqual([url, url, url]);
      expect(event({ announced: () => all.announced(Events.SEND_MESSAGE).slice(2) }).mimetype).toBe('audio/ogg');
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it('also when it is an audio', async () => {
      const all = open();
      const audio = Buffer.from('#!AMR sound').toString('base64');
      await all.service.audioWhatsapp({ number: '2001', audio });
      await all.service.audioWhatsapp({ number: '2001' }, { buffer: Buffer.from(audio, 'base64'), originalname: 'a' });
      const sent = all.announced(Events.SEND_MESSAGE);
      expect(sent).toHaveLength(2);
      for (const { message, messageType } of sent) {
        expect(messageType).toBe('audioMessage');
        expect(message).toMatchObject({ base64: audio, mimetype: 'audio/amr' });
      }
    });
  });

  it('comes with the message stored, and the same one again adds none', async () => {
    const { receive, rows, announced } = channel();
    await expect(receive()).resolves.toEqual({ status: 'success' });
    expect(rows).toHaveLength(1);
    await Promise.all([receive(), receive(data({ key: { id: 'b', remoteJid } })), receive(data({ key: { id: 'b', remoteJid } }))]);
    await settle();
    expect(rows.map((row) => row.key.id)).toEqual(['a', 'b']);
    expect(announced()).toHaveLength(2);
  });

  it('the same id in another chat is another message', async () => {
    const { receive, rows } = channel();
    await receive();
    await receive(data({ key: { id: 'a', remoteJid: '1@s.whatsapp.net' } }));
    expect(rows).toHaveLength(2);
  });

  it('asks for it again when it could not be stored or its instance is not loaded', async () => {
    const { receive, prisma, rows, announced, monitor, service } = channel();
    savedBy(prisma, configService.get<Database>('DATABASE').CONNECTION.CLIENT_NAME);
    prisma.message.create.mockRejectedValueOnce(databaseDown());
    await expect(receive()).rejects.toMatchObject({ status: 503 });
    expect(announced()).toHaveLength(0);
    monitor.waInstances = {};
    await expect(receive()).rejects.toMatchObject({ status: 503 });
    monitor.waInstances = { cloud: service };
    await receive();
    expect(rows).toHaveLength(1);
  });

  it.each([
    ['works', async () => 'hola', { speechToText: '[audio] hola' }],
    ['fails', async () => Promise.reject(new Error('no credit')), {}],
  ])('a voice note is stored and announced when its transcription %s', async (_case, speechToText, extra) => {
    const { receive, rows, service, announced } = channel({ openai: { ENABLED: true } });
    service.openaiService = { speechToText };
    const audio = () => ({ audioMessage: { seconds: 3 } });
    await receive(data({ message: audio(), messageType: 'audioMessage' }));
    await settle();
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toEqual({ ...audio(), ...extra });
    expect(announced()).toHaveLength(1);
  });

  it('does not ask for it again when its instance is of another client name, unless they are still loading', async () => {
    const { receive, prisma, monitor } = channel();
    savedBy(prisma, 'another');
    monitor.waInstances = {};
    await expect(receive()).resolves.toBeUndefined();
    monitor.isLoading = true;
    await expect(receive()).rejects.toMatchObject({ status: 503 });
  });

  describe('when several instances have the same number', () => {
    const { CLIENT_NAME } = configService.get<Database>('DATABASE').CONNECTION;
    const own = { id: 'instance-id', name: 'cloud', clientName: CLIENT_NAME, webhookSecret: null };
    const foreign = { id: 'foreign-id', name: 'foreign', clientName: 'another', webhookSecret: null };
    const among = (...saved: any[]) => {
      const all = channel();
      all.prisma.instance.findFirst.mockImplementation(
        async ({ where: { webhookSecret, clientName } }: any) =>
          saved.find(
            (row) =>
              (clientName === undefined || row.clientName === clientName) &&
              (webhookSecret ? row.webhookSecret !== null : row.webhookSecret === null),
          ) ?? null,
      );
      return all;
    };

    it('the message is for the one of this server', async () => {
      const { receive, rows } = among(foreign, own);
      await expect(receive()).resolves.toEqual({ status: 'success' });
      expect(rows).toHaveLength(1);
    });

    it('the common secret is refused as soon as one has its own, also in another server', async () => {
      const { receive, rows } = among(own, { ...foreign, webhookSecret: 'hash' });
      await expect(receive()).rejects.toMatchObject({ status: 401 });
      expect(rows).toEqual([]);
    });
  });

  describe('when Chatwoot could not be read at the start', () => {
    const start = async () => {
      const all = channel({ chatwoot: { id: 5, inbox_id: 6, conversation_id: 7 } });
      const read = vi.fn(async (): Promise<any> => ({ enabled: true }));
      Object.assign(all.service, { localChatwoot: {}, loadChatwoot: EvolutionStartupService.prototype.loadChatwoot });
      Object.assign(all.prisma, { chatwoot: { findUnique: read } });
      Object.assign(all.prisma.instance, { update: vi.fn() });
      const config = all.service.configService.get;
      all.service.configService.get = (key: string) => (key === 'CHATWOOT' ? { ENABLED: true } : config(key));
      read.mockRejectedValueOnce(databaseDown());
      await all.service.connectToWhatsapp();
      await settle();
      expect(all.service.localChatwoot.enabled).toBeUndefined();
      return { ...all, read };
    };

    it('the next messages reach it, and it is read only once more', async () => {
      const { receive, rows, read } = await start();
      await receive();
      await receive(data({ key: { id: 'b', remoteJid } }));
      await settle();
      expect(rows.map((row) => row.chatwootMessageId)).toEqual([5, 5]);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('a message that comes before it can be read is asked for again', async () => {
      const { receive, rows, read } = await start();
      read.mockRejectedValueOnce(databaseDown());
      await expect(receive()).rejects.toMatchObject({ status: 503 });
      await receive();
      await settle();
      expect(rows).toMatchObject([{ chatwootMessageId: 5 }]);
    });

    it('what is sent reaches it too', async () => {
      const { service } = await start();
      await service.textMessage({ number: '2001', text: 'hi' });
      expect(service.chatwootService.eventWhatsapp).toHaveBeenCalledWith(
        Events.SEND_MESSAGE,
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('a message keeps its Chatwoot conversation', async () => {
    const { receive, rows } = channel({ chatwoot: { id: 5, inbox_id: 6, conversation_id: 7 } });
    await receive();
    await settle();
    expect(rows[0]).toMatchObject({ chatwootMessageId: 5, chatwootInboxId: 6, chatwootConversationId: 7 });
  });

  it.each([[undefined], [null], [{}], [{ remoteJid: '' }], [{ remoteJid: ' ' }], [{ remoteJid: { not: '' } }], ['text']])(
    'an incoming message needs its chat (key: %j)',
    async (key) => {
      const { receive, rows, prisma, announced } = channel();
      await expect(receive(data({ key }))).rejects.toMatchObject({ status: 400 });
      await settle();
      expect(rows).toHaveLength(0);
      expect(prisma.contact.findFirst).not.toHaveBeenCalled();
      expect(prisma.contact.updateMany).not.toHaveBeenCalled();
      expect(announced()).toHaveLength(0);
    },
  );

  it('a call without a message is answered as before', async () => {
    const { receive } = channel();
    await expect(receive({ numberId: '1' })).resolves.toEqual({ status: 'success' });
  });
});
