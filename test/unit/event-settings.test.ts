import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { PusherController } from '@api/integrations/event/pusher/pusher.controller';
import { SqsController } from '@api/integrations/event/sqs/sqs.controller';
import { WebhookController } from '@api/integrations/event/webhook/webhook.controller';
import { WebsocketController } from '@api/integrations/event/websocket/websocket.controller';
import { ChannelStartupService } from '@api/services/channel.service';
import { configService } from '@config/env.config';

function channel(Controller: any, name: string) {
  const upsert = vi.fn(async ({ update }) => update);
  const controller = Object.assign(Object.create(Controller.prototype), {
    name,
    integrationStatus: true,
    prisma: { [name]: { upsert } },
    monitor: { waInstances: { a: { instanceId: 'id' } } },
    pusherClients: {},
    logger: { info: vi.fn(), warn: vi.fn() },
    saveQueues: vi.fn(),
  });
  return (settings: unknown) => controller.set('a', { [name]: settings });
}

it('a webhook that is saved is used at once by the channel', async () => {
  const saved = { enabled: true, webhookBase64: true };
  const prisma = { webhook: { upsert: async () => saved, findUnique: async () => saved } };
  const service: any = Object.create(ChannelStartupService.prototype);
  Object.assign(service, { instance: { id: 'id' }, localWebhook: {}, prismaRepository: prisma });
  const controller = new WebhookController(prisma as any, { waInstances: { a: service } } as any);

  await controller.set('a', { webhook: { enabled: true, base64: true } } as any);
  expect(service.localWebhook).toEqual(saved);
});

it.each([
  ['sqs', SqsController],
  ['websocket', WebsocketController],
  ['webhook', WebhookController],
  ['pusher', PusherController],
])('%s completes the events that were left out, and refuses a request without its block', async (name, Controller) => {
  const set = channel(Controller, name);

  const all = await set({ enabled: true });
  expect(all.events).toContain('MESSAGES_UPSERT');
  expect(await set({ enabled: true, events: ['QRCODE_UPDATED'] })).toMatchObject({
    enabled: true,
    events: ['QRCODE_UPDATED'],
  });
  expect(await set({ enabled: false })).toMatchObject({ enabled: false, events: [] });
  await expect(set(undefined)).rejects.toMatchObject({ status: 400 });
});

it('a webhook to an internal address is saved with a warning', async () => {
  const set = channel(WebhookController, 'webhook');
  const save = (url: string, enabled = true) => set({ enabled, url });

  for (const url of ['http://localhost:3000/hook', 'http://192.168.0.10/hook', 'http://[::1]/hook'])
    expect(await save(url)).toMatchObject({ url, warnings: [expect.stringContaining('OUTBOUND_ALLOW_PRIVATE_NETWORK')] });

  expect(await save('http://93.184.216.34/hook')).not.toHaveProperty('warnings');
  expect(await save('http://localhost:3000/hook', false)).not.toHaveProperty('warnings');

  vi.spyOn(configService, 'get').mockReturnValue({ ALLOW_PRIVATE_NETWORK: true } as any);
  expect(await save('http://localhost:3000/hook')).not.toHaveProperty('warnings');
  vi.restoreAllMocks();
});
