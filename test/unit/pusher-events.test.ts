import { beforeEach, expect, it, vi } from 'vitest';

const trigger = vi.hoisted(() => vi.fn(async (..._args: any[]): Promise<any> => undefined));
vi.mock('@api/server.module', () => ({}));
vi.mock('pusher', () => ({ default: class { trigger = trigger; } }));

import { PusherController } from '@api/integrations/event/pusher/pusher.controller';
import { ConfigService } from '@config/env.config';

const TOKEN = 'token-of-the-instance';
let controller: any;
let logged: any[];

beforeEach(() => {
  trigger.mockReset().mockResolvedValue(undefined);
  controller = Object.create(PusherController.prototype);
  logged = [];
  const settings = { enabled: true, events: ['QRCODE_UPDATED', 'MESSAGES_UPSERT'], appId: '1' };
  Object.assign(controller, {
    logger: { error: (entry: any) => logged.push(entry), log: () => undefined },
    pusherClients: { shop: { trigger } },
    globalPusherClient: { trigger },
    pusherConfig: { GLOBAL: { ENABLED: true, APP_ID: '2' }, EVENTS: { MESSAGES_UPSERT: true } },
    waMonitor: { waInstances: { shop: { instanceId: 'id-1' } } },
    get: async () => settings,
    status: true,
  });
});
const emit = (event: string, data: any) =>
  controller.emit({ instanceName: 'shop', origin: 'test', event, data, apiKey: TOKEN, local: true });

it('the token of the instance is not in what listeners get, neither in its app nor in the global one', async () => {
  await emit('messages.upsert', { text: 'hola' });
  expect(trigger).toHaveBeenCalledTimes(2);
  for (const [channel, name, body] of trigger.mock.calls) {
    expect([channel, name, body.data]).toEqual(['shop', 'messages.upsert', { text: 'hola' }]);
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  }
});

it('with private channels it uses one that needs a signature, named by the id of the instance', async () => {
  controller.pusherConfig.PRIVATE_CHANNELS = true;
  await emit('messages.upsert', {});
  expect(trigger.mock.calls.map(([channel]) => channel)).toEqual(['private-id-1', 'private-id-1']);

  // Without the id there is no private channel, and the public one is not used instead.
  delete controller.waMonitor.waInstances.shop;
  trigger.mockClear();
  await emit('messages.upsert', {});
  expect(trigger).not.toHaveBeenCalled();
});

it('private channels are off unless the installation asks for them', () => {
  const read = (value?: string) => {
    vi.stubEnv('PUSHER_PRIVATE_CHANNELS', value);
    return new ConfigService().get<any>('PUSHER').PRIVATE_CHANNELS;
  };
  expect([read(undefined), read('false'), read('true')]).toEqual([false, false, true]);
  vi.unstubAllEnvs();
});

it('a QR code goes without its image, which stays in the event the other transports send', async () => {
  const data = { qrcode: { code: '2@x', base64: 'data:image/png;base64,AAAA' } };
  await emit('qrcode.updated', data);
  expect(JSON.parse(JSON.stringify(trigger.mock.calls[0][2])).data).toEqual({ qrcode: { code: '2@x' } });
  expect(data.qrcode.base64).toBe('data:image/png;base64,AAAA');
});

it('the notice that there are no more QR codes, which carries none, is sent too', async () => {
  await emit('qrcode.updated', { message: 'QR code limit reached', statusCode: 500 });
  expect(trigger.mock.calls[0][2].data).toEqual({ message: 'QR code limit reached', statusCode: 500 });
});

it('an event Pusher refuses goes to the log and nothing else', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  trigger.mockRejectedValue(Object.assign(new Error('Unexpected status code 401'), { status: 401 }));
  await emit('messages.upsert', {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off('unhandledRejection', unhandled);
  expect(unhandled).not.toHaveBeenCalled();
  expect(logged).toHaveLength(2);
});
