import { beforeEach, expect, it, vi } from 'vitest';

const { init, server } = vi.hoisted(() => ({ init: vi.fn(), server: {} as Record<string, any> }));
vi.mock('@api/server.module', () => ({
  channelController: { init },
  eventManager: { setInstance: (name: string, data: unknown) => server.eventManager.setInstance(name, data) },
}));

import { InstanceController } from '@api/controllers/instance.controller';
import { EventManager } from '@api/integrations/event/event.manager';
import { ConfigService } from '@config/env.config';

const url = 'https://example.com/webhook';
const names = ['webhook', 'websocket', 'rabbitmq', 'nats', 'sqs', 'pusher', 'kafka'];
let stored: Record<string, any> = {};
const pusher = { appId: '1', key: 'k', secret: 's', cluster: 'eu' };

beforeEach(() => {
  stored = {};
  const table = (name: string) => [name, { upsert: async ({ create }: any) => (stored[name] = create) }];
  const monitor = { waInstances: { new: { instanceId: 'id' } } };
  server.eventManager = new EventManager(Object.fromEntries(names.map(table)), monitor as any);
  for (const name of names) server.eventManager[name].status = true;
  server.eventManager.sqs.saveQueues = async () => undefined;
  const instance = { instanceName: 'new', setInstance: vi.fn(), sendDataWebhook: vi.fn(), connectToWhatsapp: vi.fn() };
  init.mockReset().mockReturnValue(instance);
});

async function create(data: object) {
  const controller: any = Object.create(InstanceController.prototype);
  Object.assign(controller, {
    logger: { error: vi.fn(), warn: vi.fn() },
    configService: new ConfigService(),
    prismaRepository: { instance: { findMany: async (): Promise<any[]> => [] } },
    waMonitor: { waInstances: {}, saveInstance: vi.fn(), delInstanceTime: vi.fn(), deleteInstance: vi.fn() },
    settingsService: { create: vi.fn() },
  });
  await controller.createInstance({ instanceName: 'new', ...data });
}

it.each(['websocket', 'rabbitmq', 'nats', 'sqs', 'kafka'])('%s is off when it says so, and on when it does not', async (name) => {
  await create({ [name]: { enabled: false, events: ['MESSAGES_UPSERT'] } });
  expect(stored[name]).toMatchObject({ enabled: false });

  await create({ [name]: { events: ['MESSAGES_UPSERT'] } });
  expect(stored[name]).toMatchObject({ enabled: true, events: ['MESSAGES_UPSERT'] });
});

it.each([
  ['webhook', { url }],
  ['pusher', pusher],
])('%s is stored turned off, and is not asked for what it needs to work', async (name, complete) => {
  await create({ [name]: { ...complete, enabled: false } });
  expect(stored[name]).toMatchObject({ ...complete, enabled: false });

  delete stored[name];
  await create({ [name]: { enabled: false } });
  expect(stored).toEqual({});

  await create({ [name]: complete });
  expect(stored[name]).toMatchObject({ ...complete, enabled: true });
});

it('takes the loose fields that its validator knows', async () => {
  const events = ['MESSAGES_UPSERT'];
  await create({
    Integration: 'EVOLUTION',
    ...{ webhookUrl: url, webhookByEvents: true, webhookBase64: true, webhookEvents: events },
    ...{ rabbitmqEnabled: true, rabbitmqEvents: events, natsEnabled: true, sqsEnabled: false, sqsEvents: events },
  });
  expect(init.mock.calls[0][0].integration).toBe('EVOLUTION');
  expect(stored.webhook).toMatchObject({ enabled: true, url, webhookByEvents: true, webhookBase64: true, events });
  expect(stored.rabbitmq).toMatchObject({ enabled: true, events });
  expect(stored.nats.events).toContain('MESSAGES_UPSERT');
  expect(stored).not.toHaveProperty('sqs');
});

it('the current fields win over the loose ones', async () => {
  await create({
    ...{ Integration: 'EVOLUTION', integration: 'WHATSAPP-BAILEYS' },
    ...{ webhookUrl: 'https://old.example.com', webhook: { url } },
  });
  expect(init.mock.calls[0][0].integration).toBe('WHATSAPP-BAILEYS');
  expect(stored.webhook.url).toBe(url);
});
