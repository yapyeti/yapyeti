import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { MetaController } from '@api/integrations/channel/meta/meta.controller';
import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { DifyService } from '@api/integrations/chatbot/dify/services/dify.service';
import { EvoaiService } from '@api/integrations/chatbot/evoai/services/evoai.service';
import { EvolutionBotService } from '@api/integrations/chatbot/evolutionBot/services/evolutionBot.service';
import { FlowiseService } from '@api/integrations/chatbot/flowise/services/flowise.service';
import { N8nService } from '@api/integrations/chatbot/n8n/services/n8n.service';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { TypebotService } from '@api/integrations/chatbot/typebot/services/typebot.service';
import { WebhookController } from '@api/integrations/event/webhook/webhook.controller';
import { configService } from '@config/env.config';
import { storedMediaAgents } from '@utils/publicHttpAgents';
import ChatwootClient from '@figuro/chatwoot-sdk';

const server = createServer((_req, res) => {
  hits += 1;
  res.setHeader('content-type', 'application/json').end('{}');
});
let hits = 0;
let url: string;

beforeEach(async () => {
  hits = 0;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function config(values: Record<string, unknown>) {
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) => values[key] ?? get(key)) as any);
}

const instance = { instanceName: 'a', instanceId: 'a-id', id: 'a-id', name: 'a', token: 'token' };
const session = { id: 's', sessionId: 's' };
const jid = '1@s.whatsapp.net';
const prisma: any = {
  integrationSession: {
    update: vi.fn(),
    create: vi.fn(async ({ data }: any) => ({ id: 's', ...data })),
    findFirst: vi.fn(),
    deleteMany: vi.fn(async () => ({ count: 1 })),
  },
};

const ask = (Service: any, bot: object) => {
  const service = new Service({ waInstances: {} }, prisma, configService, {});
  service.sendMessageWhatsApp = vi.fn();
  return service.sendMessageToBot(instance, session, {}, bot, jid, 'name', 'hello', undefined);
};

const requests: [string, () => Promise<unknown>][] = [
  ['n8n', () => ask(N8nService, { webhookUrl: url })],
  ['Dify', () => ask(DifyService, { botType: 'chatBot', apiUrl: url })],
  ['Dify text generator', () => ask(DifyService, { botType: 'textGenerator', apiUrl: url })],
  ['Flowise', () => ask(FlowiseService, { apiUrl: url })],
  ['EvoAI', () => ask(EvoaiService, { agentUrl: url })],
  ['Evolution Bot', () => ask(EvolutionBotService, { apiUrl: url })],
  [
    'Typebot',
    () =>
      new TypebotService({ waInstances: {} } as any, configService, prisma, {} as any).createNewSession(
        instance as any,
        {
          url,
          typebot: 'bot',
          remoteJid: jid,
        },
      ),
  ],
  [
    'OpenAI function',
    () => {
      const service: any = new OpenaiService({ waInstances: {} } as any, prisma, configService);
      const call = { id: 'c', function: { name: 'f', arguments: '{}' } };
      const pending = {
        status: 'requires_action',
        required_action: { type: 'submit_tool_outputs', submit_tool_outputs: { tool_calls: [call] } },
      };
      const retrieve = vi
        .fn()
        .mockResolvedValueOnce({ status: 'queued' })
        .mockResolvedValueOnce(pending)
        .mockResolvedValue({ status: 'completed' });
      const threads = { runs: { retrieve, submitToolOutputs: vi.fn() }, messages: { list: vi.fn() } };
      service.client = { beta: { threads } };
      return service.getAIResponse('thread', 'run', url, jid, 'name');
    },
  ],
  [
    'Meta template webhook',
    () =>
      new MetaController(
        { template: { findFirst: async () => ({ webhookUrl: url }) } } as any,
        {} as any,
      ).receiveWebhook({
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'message_template_status_update', value: {} }] }],
      }),
  ],
  [
    'audio to convert',
    () =>
      (BaileysStartupService.prototype as any).processAudioMp4.call(
        { logger: { verbose: vi.fn(), error: vi.fn() } },
        `${url}/a.mp3`,
      ),
  ],
  [
    'Chatwoot SDK',
    () => {
      const service: any = new ChatwootService({} as any, configService, prisma, {} as any);
      service.provider = { url, token: 't' };
      const client = new ChatwootClient({ config: service.getClientCwConfig() });
      return client.inboxes.list({ accountId: 1 });
    },
  ],
];

describe('addresses written by a user', () => {
  it.each(requests)('%s does not reach the internal network', async (_name, request) => {
    config({ OUTBOUND: { ALLOW_PRIVATE_NETWORK: false } });
    await request().catch(() => undefined);
    expect(hits).toBe(0);
  });

  it.each(requests)('%s works when the operator allows it', async (_name, request) => {
    config({ OUTBOUND: { ALLOW_PRIVATE_NETWORK: true } });
    await request().catch(() => undefined);
    expect(hits).toBe(1);
  });

  it('the webhook of an instance is stopped once, with the reason, and the global one still goes out', async () => {
    config({
      OUTBOUND: { ALLOW_PRIVATE_NETWORK: false },
      WEBHOOK: { GLOBAL: { ENABLED: true, URL: url }, EVENTS: { MESSAGES_UPSERT: true }, REQUEST: {}, RETRY: {} },
    });
    const controller = Object.create(WebhookController.prototype);
    const logger = { log: vi.fn(), error: vi.fn() };
    Object.assign(controller, {
      logger,
      monitor: { waInstances: { a: instance } },
      get: async () => ({ enabled: true, url, events: ['MESSAGES_UPSERT'] }),
    });

    await controller.emit({ instanceName: 'a', origin: 'test', event: 'messages.upsert', data: {}, local: true });

    expect(hits).toBe(1);
    const reasons = logger.error.mock.calls.filter(([entry]) =>
      entry.message.includes('OUTBOUND_ALLOW_PRIVATE_NETWORK'),
    );
    expect(reasons).toHaveLength(1);
  });

  it('media kept in the S3 server of the deployment can still be read', () => {
    const S3 = { ENABLE: true, ENDPOINT: 'minio', PORT: 9000, USE_SSL: false, BUCKET_NAME: 'evolution' };
    config({ OUTBOUND: { ALLOW_PRIVATE_NETWORK: false }, S3 });
    expect(storedMediaAgents('http://minio:9000/evolution/a.ogg')).toEqual({});
    expect(storedMediaAgents('http://10.0.0.1/a.ogg')).toHaveProperty('httpAgent');

    config({ OUTBOUND: { ALLOW_PRIVATE_NETWORK: false }, S3: { ...S3, PORT: 443, USE_SSL: true } });
    expect(storedMediaAgents('https://minio/evolution/a.ogg')).toEqual({});
  });

  it.each([
    ['another port', 'http://minio:9001/evolution/a.ogg'],
    ['another protocol', 'https://minio:9000/evolution/a.ogg'],
    ['another bucket', 'http://minio:9000/other/a.ogg'],
    ['a path that leaves the bucket', 'http://minio:9000/evolution/../minio/admin'],
  ])('%s of the S3 server is not the media the API stored', (_case, address) => {
    const S3 = { ENABLE: true, ENDPOINT: 'minio', PORT: 9000, USE_SSL: false, BUCKET_NAME: 'evolution' };
    config({ OUTBOUND: { ALLOW_PRIVATE_NETWORK: false }, S3 });
    expect(storedMediaAgents(address)).toHaveProperty('httpAgent');
  });
});
