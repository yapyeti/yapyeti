import { inspect } from 'node:util';

import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({
  channelController: { init: () => ({ instanceName: 'new', setInstance: vi.fn(), sendDataWebhook: vi.fn() }) },
  eventManager: { setInstance: vi.fn() },
}));

import { InstanceController } from '@api/controllers/instance.controller';
import { ConfigService } from '@config/env.config';

const TOKEN = 'token-that-shop-has';
let logged = '';
beforeEach(() => {
  logged = '';
  vi.spyOn(console, 'log').mockImplementation((...args) => void (logged += args.map((arg) => inspect(arg)).join(' ')));
});

/** Creates an instance as the API does, next to one called `shop`. Says whether it was stored. */
async function create(integration: string, token: string, ofShop = integration) {
  const saveInstance = vi.fn(async () => undefined);
  const findMany = async ({ where }: any) => (where.token === TOKEN ? [{ name: 'shop', integration: ofShop }] : []);
  const controller: any = Object.create(InstanceController.prototype);
  Object.assign(controller, {
    logger: { error: vi.fn(), warn: vi.fn() },
    configService: new ConfigService(),
    prismaRepository: { instance: { findMany } },
    waMonitor: { waInstances: {}, saveInstance, delInstanceTime: vi.fn() },
    settingsService: { create: vi.fn() },
  });
  const error = await controller.createInstance({ instanceName: 'new', integration, token }).catch((e: any) => e);
  return { isStored: saveInstance.mock.calls.length === 1, error };
}

it.each(['WHATSAPP-BAILEYS', 'EVOLUTION'])('%s refuses the token of another instance', async (integration) => {
  const { isStored, error } = await create(integration, TOKEN);
  expect(isStored).toBe(false);
  expect(error).toMatchObject({ status: 400 });
  expect(inspect(error)).not.toMatch(/shop|token-that/);
});

it.each([
  ['WHATSAPP-BUSINESS', 'WHATSAPP-BAILEYS'],
  ['EVOHUB', 'EVOLUTION'],
  ['WHATSAPP-BAILEYS', 'WHATSAPP-BUSINESS'],
])('%s refuses the token of one of %s', async (integration, ofShop) => {
  const { isStored, error } = await create(integration, TOKEN, ofShop);
  expect(isStored).toBe(false);
  expect(error).toMatchObject({ status: 400 });
});

it.each(['WHATSAPP-BUSINESS', 'EVOHUB'])(
  '%s creates it, and the log says who shares the token',
  async (integration) => {
    expect((await create(integration, TOKEN)).isStored).toBe(true);
    expect(logged).toMatch(/"new" has the same token as "shop"/);
    expect(logged).not.toContain(TOKEN);
  },
);

it.each(['WHATSAPP-BAILEYS', 'WHATSAPP-BUSINESS'])(
  '%s with its own token is created without notice',
  async (integration) => {
    expect((await create(integration, 'its-own')).isStored).toBe(true);
    expect(logged).not.toContain('same token');
  },
);
