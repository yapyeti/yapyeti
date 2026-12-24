import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));
vi.mock('pusher', () => ({ default: vi.fn() }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { chatwootImport } from '@api/integrations/chatbot/chatwoot/utils/chatwoot-import-helper';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { PusherController } from '@api/integrations/event/pusher/pusher.controller';
import { ConfigService, configService } from '@config/env.config';
import { mediaObjectName } from '@utils/mediaObjectName';
import Pusher from 'pusher';

afterEach(() => vi.restoreAllMocks());

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('two instances served at the same time', () => {
  it('each OpenAI conversation keeps the key of its own instance', async () => {
    const prisma = { openaiCreds: { findFirst: async ({ where }: any) => ({ apiKey: `key-${where.instanceId}` }) } };
    const service: any = new OpenaiService({} as any, prisma as any, new ConfigService());
    const used: Record<string, string> = {};
    vi.spyOn(OpenaiService.prototype as any, 'processChatCompletionMessage').mockImplementation(async function (
      this: any,
      instance: any,
    ) {
      await pause(20);
      used[instance.name] = this.client.apiKey;
      return 'answer';
    });
    vi.spyOn(OpenaiService.prototype as any, 'sendMessageWhatsApp').mockResolvedValue(undefined);
    prisma['integrationSession'] = { update: async () => undefined };

    const run = (name: string) =>
      service.process(
        { name },
        '1@s.whatsapp.net',
        { botType: 'chatCompletion', openaiCredsId: 'c', instanceId: name },
        { id: 's', status: 'opened', sessionId: 's' },
        {},
        'hello',
      );
    await Promise.all([run('a'), run('b')]);

    expect(used).toEqual({ a: 'key-a', b: 'key-b' });
  });

  it('each Chatwoot event uses the account of its own instance', async () => {
    const service: any = new ChatwootService({} as any, new ConfigService(), {} as any, {} as any);
    vi.spyOn(service, 'getProvider').mockImplementation(async ({ instanceName }: any) => ({
      url: 'https://chatwoot.example.test',
      token: `token-${instanceName}`,
    }));
    const used: Record<string, string> = {};
    vi.spyOn(ChatwootService.prototype as any, 'handleWebhook').mockImplementation(async function (
      this: any,
      instance: any,
    ) {
      await this.clientCw(instance);
      await pause(20);
      used[instance.instanceName] = this.provider.token;
    });

    await Promise.all(['a', 'b'].map((instanceName) => service.receiveWebhook({ instanceName }, {})));

    expect(used).toEqual({ a: 'token-a', b: 'token-b' });
  });

  it('the notice that an import starts uses the account of its own instance', async () => {
    const service: any = new ChatwootService({} as any, new ConfigService(), {} as any, {} as any);
    vi.spyOn(service, 'isImportHistoryAvailable').mockReturnValue(true);
    const used: Record<string, string> = {};
    vi.spyOn(service, 'createBotMessage').mockImplementation(async function (this: any, { instanceName }: any) {
      this.provider = { token: `token-${instanceName}` };
      await pause(5);
      used[instanceName] = this.provider.token;
    });

    ['a', 'b'].forEach((instanceName) => service.startImportHistoryMessages({ instanceName }));
    await pause(30);

    expect(used).toEqual({ a: 'token-a', b: 'token-b' });
  });
});

it.each(['importHistoryMessages', 'syncLostMessages'])(
  '%s knows its account when the inbox comes from the cache',
  async (method) => {
    const importMessages = vi.spyOn(chatwootImport, 'importHistoryMessages').mockResolvedValue(0);
    const provider = { accountId: '1', url: 'https://chatwoot.example.test', token: 'token-a' };
    const cached: Record<string, unknown> = { 'a:getProvider': provider, 'a:getInbox': { id: 7 } };
    const waInstance = { prepareMessage: (message: unknown) => message };
    const saved = [{ key: { id: 'LOST', remoteJid: '1@s.whatsapp.net' }, message: {}, messageTimestamp: 1 }];
    const service: any = new ChatwootService(
      { waInstances: { a: waInstance } } as any,
      { get: () => ({ SAVE_DATA: { MESSAGE_UPDATE: true } }) } as any,
      { message: { findMany: async () => saved } } as any,
      { has: async (key: string) => key in cached, get: async (key: string) => cached[key], set: vi.fn() } as any,
    );
    service.pgClient = { query: async () => ({ rows: [] }) };
    vi.spyOn(service, 'isImportHistoryAvailable').mockReturnValue(true);
    vi.spyOn(service, 'createBotMessage').mockResolvedValue(undefined);
    vi.spyOn(service, 'updateContactAvatarInRecentConversations').mockResolvedValue(undefined);

    await service[method]({ instanceName: 'a' }, provider, (message: unknown) => message);

    expect(importMessages).toHaveBeenCalledTimes(1);
    expect(importMessages.mock.calls[0][3]).toEqual(provider);
  },
);

describe('messages with the same id in two instances', () => {
  it('deleting one looks only in its own instance', async () => {
    const findFirst = vi.fn(async () => null);
    const service = Object.assign(Object.create(BaileysStartupService.prototype), {
      instance: { id: 'a' },
      client: { sendMessage: async () => ({ key: {}, message: { protocolMessage: { key: { id: 'SHARED' } } } }) },
      prismaRepository: { message: { findFirst } },
      configService,
    });
    await BaileysStartupService.prototype.deleteMessage.call(service as any, { id: 'SHARED', remoteJid: 'g' } as any);
    expect(findFirst).toHaveBeenCalledWith({ where: expect.objectContaining({ instanceId: 'a' }) });
  });

  it('editing one looks only in its own instance', async () => {
    const findFirst = vi.fn(async () => null);
    const jid = '1@s.whatsapp.net';
    const service = Object.assign(Object.create(BaileysStartupService.prototype), {
      instance: { id: 'a' },
      logger: { error: vi.fn() },
      localChatwoot: {},
      client: { sendMessage: async () => ({ key: {}, message: { protocolMessage: { key: { id: 'SHARED' } } } }) },
      formatUpdateMessage: async () => ({ text: 'x' }),
      findStoredMessage: async () => ({ key: { remoteJid: jid, fromMe: true }, messageTimestamp: Date.now() / 1000 }),
      sendDataWebhook: vi.fn(),
      prismaRepository: { message: { findFirst } },
      configService: {
        get: (key: string) => (key === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: true } } : { ENABLED: false }),
      },
    });
    await BaileysStartupService.prototype.updateMessage
      .call(service as any, { number: jid, text: 'x', key: { id: 'SHARED' } } as any)
      .catch(() => undefined);
    expect(findFirst).toHaveBeenCalledWith({ where: expect.objectContaining({ instanceId: 'a' }) });
  });
});

describe('names of stored files', () => {
  it('never leave the folder of the instance', () => {
    for (const name of ['../../../../b/x.pdf', '..', '..\\..\\x', '/etc/x']) {
      expect(mediaObjectName('a', '1@s.whatsapp.net', 'document', name)).toMatch(
        /^a\/1@s\.whatsapp\.net\/document(\/[^/]+)?$/,
      );
    }
  });

  it('stay the same for a normal name', () => {
    expect(mediaObjectName('a', '1@g.us', 'document', '1_Factura 1.2.pdf')).toBe('a/1@g.us/document/1_Factura 1.2.pdf');
  });
});

it('a Pusher cluster that is an address is never used', async () => {
  const controller: any = Object.create(PusherController.prototype);
  const upsert = async ({ create }: any) => create;
  Object.assign(controller, { name: 'pusher', pusherClients: {}, logger: { info: vi.fn(), warn: vi.fn() } });
  Object.defineProperty(controller, 'monitor', { value: { waInstances: { a: { instanceId: 'a' } } } });
  Object.defineProperty(controller, 'prisma', { value: { pusher: { upsert } } });
  const set = (cluster: string) =>
    controller.set('a', {
      pusher: { enabled: true, events: [], appId: '1', key: 'k', secret: 's', cluster, useTLS: false },
    });

  await set('x@127.0.0.1:80/a?b=');
  expect(Pusher).not.toHaveBeenCalled();
  await set('eu');
  expect(Pusher).toHaveBeenCalledTimes(1);
});
