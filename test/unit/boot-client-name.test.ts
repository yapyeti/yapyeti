import { ConfigService } from '@config/env.config';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { WAMonitoringService } from '@api/services/monitor.service';

function bootWith(saved: string[]) {
  const service: any = Object.assign(Object.create(WAMonitoringService.prototype), {
    logger: { warn: vi.fn() },
    configService: { get: () => ({ CONNECTION: { CLIENT_NAME: 'mine' } }) },
    prismaRepository: {
      instance: {
        findMany: async ({ where }: any) =>
          saved.filter((name) => !where || name === where.clientName).map((clientName) => ({ clientName })),
      },
    },
    loadBootInstances: vi.fn(),
  });
  return service.loadInstancesFromDatabasePostgres().then(() => service);
}

it('says which client name the saved instances belong to when none is loaded', async () => {
  const service = await bootWith(['old']);

  expect(service.loadBootInstances).not.toHaveBeenCalled();
  expect(service.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/CLIENT_NAME="mine".*instances of: old/));
});

it('says nothing for an empty database or when there are instances to load', async () => {
  expect((await bootWith([])).logger.warn).not.toHaveBeenCalled();

  const service = await bootWith(['mine', 'old']);
  expect(service.loadBootInstances).toHaveBeenCalledTimes(1);
  expect(service.logger.warn).not.toHaveBeenCalled();
}, 60_000);

describe('while the saved instances load', () => {
  async function load(findMany: () => Promise<any[]>) {
    const monitor: any = Object.assign(Object.create(WAMonitoringService.prototype), {
      isLoading: true,
      db: { SAVE_DATA: { INSTANCE: true } },
      configService: new ConfigService(),
      prismaRepository: { instance: { findMany } },
      logger: { error: vi.fn(), warn: vi.fn() },
    });
    await monitor.loadInstance();
    return monitor.isLoading;
  }

  it('the mark goes away at the end, and stays when they could not be read', async () => {
    expect(await load(async () => [])).toBe(false);
    expect(await load(async () => Promise.reject(new Error('down')))).toBe(true);
  });

  it('it is on from the start', () => {
    const config = new ConfigService();
    const monitor = new WAMonitoringService({ on: vi.fn() } as any, config, {} as any, {} as any, {} as any, {} as any, {} as any);
    expect(monitor.isLoading).toBe(true);
  });
});
