import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ waMonitor: {}, eventManager: {} }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { ConfigService } from '@config/env.config';
import { EventEmitter2 } from 'eventemitter2';

const PN = '34600000000@s.whatsapp.net';
const LID = '111@lid';

afterEach(() => vi.restoreAllMocks());

function voiceOf(instance: Record<string, unknown>) {
  const none = {} as any;
  const service: any = new BaileysStartupService(new ConfigService(), new EventEmitter2(), none, none, none, none, none);
  Object.assign(service, instance);
  return { service, voip: service.voip };
}

it('gives the voice service both addresses of a caller', async () => {
  const lidMapping = { getLIDForPN: async (pn: string) => (pn === PN ? LID : null), getPNForLID: async () => PN };
  const { voip } = voiceOf({ client: { signalRepository: { lidMapping } } });
  const byPhone = await voip.identify(PN.replace('@', ':3@'));
  const byLid = await voip.identify(LID);
  expect(byPhone.caller.also).toBeDefined();
  expect(byLid).toEqual(byPhone);
});

it('lets the voice service wait until its notices are delivered', async () => {
  const { service, voip } = voiceOf({});
  let delivered: () => void;
  vi.spyOn(service, 'sendDataWebhook').mockReturnValue(new Promise<void>((resolve) => (delivered = resolve)));
  voip.emit('voip.ended', {});
  let closed = false;
  const closing = voip.close().then(() => (closed = true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(closed).toBe(false);
  delivered();
  await closing;
});

it('does not wait for the other notices, which can be retried for minutes', async () => {
  const { service, voip } = voiceOf({});
  vi.spyOn(service, 'sendDataWebhook').mockReturnValue(new Promise(() => undefined));
  voip.emit('voip.state', {});
  const timeout = new Promise((_resolve, reject) => setTimeout(() => reject(new Error('still waiting')), 1_000));
  await Promise.race([voip.close(), timeout]);
});
