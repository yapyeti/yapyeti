import { beforeEach, expect, it, vi } from 'vitest';

const findSettings = vi.hoisted(() => vi.fn());
vi.mock('@api/server.module', () => ({ waMonitor: { waInstances: { one: { findSettings } } } }));

// First, because the routers and their base import each other.
import '@api/integrations/channel/whatsapp/voip/voip.service';
import { ChannelStartupService } from '@api/services/channel.service';
import { SettingsService } from '@api/services/settings.service';
import { SettingsDto } from '@api/dto/settings.dto';
import { wavoipNeedsGlobalKey } from '@api/routes/settings.router';
import { caught } from '../fixtures/voip-fakes';

beforeEach(() => findSettings.mockResolvedValue({ wavoipToken: 'saved' }));

it.each([
  ['{"rejectCall":false}', false],
  ['{"wavoipToken":""}', false],
  ['{"wavoipToken":"saved"}', false],
  ['{"wavoipToken":"other"}', true],
  ['{"__proto__":{"wavoipToken":"other"}}', true],
  // It cannot be left out of what is saved, as the one below.
  ['{"__proto__":{"wavoipToken":"saved"}}', true],
])('%s needs the global key: %s', async (body, needed) => {
  const next = vi.fn();
  const request = { body: JSON.parse(body), params: { instanceName: 'one' }, get: () => 'instance-key' } as any;
  const pass = async () => wavoipNeedsGlobalKey(request, {} as any, next);
  if (needed) expect(await caught(pass)).toMatchObject({ status: 401 });
  else await pass();
  expect(next).toHaveBeenCalledTimes(needed ? 0 : 1);
});

it('needs the global key to turn it on again', async () => {
  findSettings.mockResolvedValue({ wavoipToken: '' });
  const request = { body: { wavoipToken: 'saved' }, params: { instanceName: 'one' }, get: () => 'instance-key' } as any;
  expect(await caught(() => wavoipNeedsGlobalKey(request, {} as any, vi.fn()))).toMatchObject({ status: 401 });
});

it('does not turn it on again with a request that was on its way when it was turned off', async () => {
  const row: Record<string, unknown> = { wavoipToken: 'saved' };
  const upsert = async ({ update }: any) => {
    for (const [name, value] of Object.entries(update)) if (value !== undefined) row[name] = value;
  };
  const client = { ws: { close: vi.fn(), connect: vi.fn() } };
  const localSettings = { wavoipToken: 'saved' };
  const prismaRepository = { setting: { upsert } };
  const instance = Object.assign(Object.create(ChannelStartupService.prototype), { prismaRepository, localSettings, client });
  Object.defineProperty(instance, 'instanceId', { value: 'one' });

  const request = { body: { rejectCall: true, wavoipToken: 'saved' }, params: { instanceName: 'one' }, get: () => 'instance-key' };
  await wavoipNeedsGlobalKey(request as any, {} as any, vi.fn());
  await instance.setSettings({ wavoipToken: '' });
  await instance.setSettings(Object.assign(new SettingsDto(), request.body));

  expect(row).toEqual({ rejectCall: true, wavoipToken: '' });
  expect(localSettings).toMatchObject({ rejectCall: true, wavoipToken: '' });
  expect(client.ws.connect).not.toHaveBeenCalled();
});

it('reads the settings without the token, and saving them as they were read keeps it', async () => {
  const row = { rejectCall: false, wavoipToken: 'saved' };
  const setSettings = vi.fn();
  findSettings.mockImplementation(async () => ({ ...row }));
  const service = new SettingsService({ waInstances: { one: { findSettings, setSettings } } } as any);
  const read = await service.find({ instanceName: 'one' });
  expect(read).toEqual({ rejectCall: false });
  // The guard still compares with the saved one.
  const request = { body: { ...read, wavoipToken: 'other' }, params: { instanceName: 'one' }, get: () => 'instance-key' };
  expect(await caught(() => wavoipNeedsGlobalKey(request as any, {} as any, vi.fn()))).toMatchObject({ status: 401 });

  const upsert = vi.fn();
  const instance = Object.assign(Object.create(ChannelStartupService.prototype), {
    prismaRepository: { setting: { upsert } },
    localSettings: { wavoipToken: 'saved' },
  });
  Object.defineProperty(instance, 'instanceId', { value: 'one' });
  await instance.setSettings(read);
  expect(upsert.mock.calls[0][0].update.wavoipToken).toBeUndefined();
  expect(instance.localSettings.wavoipToken).toBe('saved');
});

it.each([
  ['never connected', undefined, 0],
  ['disconnected', { ws: { isClosed: true } }, 0],
  ['connected', { ws: { isClosed: false } }, 1],
])('saves the token of an instance that is %s and reconnects only if it was connected', async (_name, client: any, times) => {
  const ws = Object.assign(client?.ws ?? {}, { close: vi.fn(), connect: vi.fn() });
  const upsert = vi.fn();
  const instance = Object.assign(Object.create(ChannelStartupService.prototype), {
    prismaRepository: { setting: { upsert } },
    localSettings: {},
    client,
  });
  Object.defineProperty(instance, 'instanceId', { value: 'one' });
  await instance.setSettings({ wavoipToken: 'new' });
  expect(upsert.mock.calls[0][0].create.wavoipToken).toBe('new');
  expect(instance.localSettings.wavoipToken).toBe('new');
  expect(ws.close).toHaveBeenCalledTimes(times);
  expect(ws.connect).toHaveBeenCalledTimes(times);
});
