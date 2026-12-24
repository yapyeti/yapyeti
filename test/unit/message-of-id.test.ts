import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() }, eventManager: { emit: vi.fn() } }));

import { EvolutionStartupService } from '@api/integrations/channel/evolution/evolution.channel.service';
import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { configService } from '@config/env.config';
import { messageOfId } from '@utils/messageOfId';

afterEach(() => vi.restoreAllMocks());

const chat = '1001@s.whatsapp.net';
const key = { id: 'MID', remoteJid: chat, fromMe: false };
const row = {
  id: 'row-1',
  key,
  message: { pollCreationMessage: {} },
  messageTimestamp: 1,
  MessageUpdate: [{ id: 'u' }],
};

function setup(PROVIDER: string, Service: any = BaileysStartupService) {
  const get = configService.get.bind(configService);
  const provided = (name: any) =>
    name === 'DATABASE' ? { ...get(name), PROVIDER, SAVE_DATA: { HISTORIC: true } } : get(name);
  vi.spyOn(configService, 'get').mockImplementation(provided as any);
  const asked: any[] = [];
  const find = (result: any) => async (query: any) => (asked.push(query?.where), result);
  const prismaRepository = {
    $queryRaw: vi.fn(async (_query: any) => [{ id: 'row-1' }]),
    message: {
      findFirst: find(row),
      findMany: find([row]),
      count: find(1),
      create: vi.fn(),
    },
    contact: { findFirst: async (): Promise<any> => null },
  };
  const logger = { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const service = Object.assign(Object.create(Service.prototype), {
    instance: { id: 'instance-id', name: 'a' },
    instanceId: 'instance-id',
    configService: { get: provided },
    prismaRepository,
    logger,
    localSettings: {},
    client: { fetchMessageHistory: async () => 'request', user: { id: '1@s.whatsapp.net' } },
  });
  return { service, prismaRepository, asked: () => JSON.stringify(asked), asks: asked };
}

const metaContent = (value: object) => ({ metadata: { phone_number_id: '1' }, ...value });
const uses: Array<[string, any, (service: any) => Promise<unknown>]> = [
  ['a message that WhatsApp delivers again', BaileysStartupService, (service) => service.storedCopy(key)],
  [
    'the message behind a deletion in a group',
    BaileysStartupService,
    (service) => {
      service.findStoredMessage = async () => undefined;
      return service.findInChat('MID', { ...key, remoteJid: '1-2@g.us' });
    },
  ],
  [
    'the message of a poll',
    BaileysStartupService,
    (service) => service.getMessageSecretContext(key, ['none']).catch(() => undefined),
  ],
  [
    'the message to ask for the history from',
    BaileysStartupService,
    (service) => {
      service.lastHistoryRequestAt = 0;
      return service.fetchHistoryOnDemand({ chat, messageId: 'MID' });
    },
  ],
  [
    'the search of the API',
    BaileysStartupService,
    (service) => service.fetchMessages({ where: { key: { id: 'MID' } } }),
  ],
  [
    'the search of the API in Meta',
    BusinessStartupService,
    (service) => service.fetchMessages({ where: { key: { id: 'MID' } } }),
  ],
  [
    'the search of the API in Evolution',
    EvolutionStartupService,
    (service) => service.fetchMessages({ where: { key: { id: 'MID' } } }),
  ],
  ['a repeated webhook of Meta', BusinessStartupService, (service) => service.storeOnce('MID', async () => undefined)],
  [
    'a status of Meta',
    BusinessStartupService,
    (service) =>
      service.messageHandle(metaContent({ statuses: [{ id: 'MID', recipient_id: '1001', status: 'read' }] }), {}, {}),
  ],
  ['a repeated webhook of Evolution', EvolutionStartupService, (service) => service.isStored(key)],
];

describe('looking for a stored message by its id', () => {
  it.each(uses)('MySQL first gets its rows from the index: %s', async (_name, Service, use) => {
    const { service, prismaRepository, asked } = setup('mysql', Service);
    await use(service);
    expect(prismaRepository.$queryRaw).toHaveBeenCalledTimes(1);
    const [[{ sql, values }]] = prismaRepository.$queryRaw.mock.calls;
    // The same expression as the index, or MySQL does not use it.
    expect(sql).toContain("LEFT(JSON_UNQUOTE(JSON_EXTRACT(Message.`key`, '$.id')), 191) = ?");
    expect(values).toEqual(['instance-id', 'MID', 'MID']);
    expect(asked()).toContain('"id":{"in":["row-1"]}');
    expect(asked()).not.toContain('$.id');
  });

  it.each(uses)('PostgreSQL is asked as before: %s', async (_name, Service, use) => {
    const { service, prismaRepository, asked } = setup('postgresql', Service);
    await use(service);
    expect(prismaRepository.$queryRaw).not.toHaveBeenCalled();
    expect(asked()).toContain('"key":{"path":["id"],"equals":"MID"}');
  });

  it('finds nothing when there are no rows', async () => {
    const { prismaRepository } = setup('mysql');
    prismaRepository.$queryRaw.mockResolvedValue([]);
    expect(await messageOfId(prismaRepository as any, 'instance-id', 'MID')).toEqual({ id: { in: [] } });
  });
});
