// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { EventEmitter2 } from 'eventemitter2';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { InstanceController } from '@api/controllers/instance.controller';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService } from '@config/env.config';

const logger = { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), verbose: vi.fn() };

describe('InstanceController.deleteInstance', () => {
  it('is not a success while the database does not answer: the instance would still be there', async () => {
    const eventEmitter = { emit: vi.fn() };
    const logoutInstance = vi.fn();
    const down = Object.assign(new Error('not reachable'), { code: 'P1001' });
    const controller = Object.assign(Object.create(InstanceController.prototype), {
      logger,
      eventEmitter,
      configService: { get: () => ({ ENABLED: false }) },
      prismaRepository: { instance: { findFirst: async () => Promise.reject(down) } },
      waMonitor: { waInstances: { one: { connectionStatus: { state: 'open' }, logoutInstance } } },
    });
    await expect(controller.deleteInstance({ instanceName: 'one' })).rejects.toMatchObject({
      status: 500,
      message: [expect.stringContaining('"one"')],
    });
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(logoutInstance).not.toHaveBeenCalled();
  });

  it.each([
    [true, 500],
    [false, 200],
  ])('of one that is not loaded, while the server starts (%s), answers %s', async (isLoading, status) => {
    const eventEmitter = { emit: vi.fn() };
    const controller = Object.assign(Object.create(InstanceController.prototype), {
      logger,
      eventEmitter,
      configService: { get: () => ({ ENABLED: false }) },
      prismaRepository: { instance: { findFirst: async () => ({ id: 'one' }) } },
      waMonitor: { waInstances: {}, isLoading },
    });
    const answer = await controller.deleteInstance({ instanceName: 'one' }).catch((error: any) => error);
    if (status === 200) expect(answer).toMatchObject({ status: 'SUCCESS' });
    else expect(answer).toMatchObject({ status, message: [expect.stringContaining('"one"')] });
    expect(eventEmitter.emit).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it('is not a success when the database fails during its logout', async () => {
    const eventEmitter = { emit: vi.fn() };
    const findFirst = vi.fn().mockResolvedValueOnce({ id: 'one' }).mockRejectedValue(new Error('not reachable'));
    const logoutInstance = async () => Promise.reject(new Error('not reachable'));
    const controller = Object.assign(Object.create(InstanceController.prototype), {
      logger,
      eventEmitter,
      configService: { get: () => ({ ENABLED: false }) },
      prismaRepository: { instance: { findFirst } },
      waMonitor: { waInstances: { one: { connectionStatus: { state: 'close' }, logoutInstance } } },
    });
    await expect(controller.deleteInstance({ instanceName: 'one' })).rejects.toMatchObject({ status: 500 });
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('still removes the instance when clearing the Chatwoot cache fails', async () => {
    const eventEmitter = { emit: vi.fn() };
    const controller = Object.assign(Object.create(InstanceController.prototype), {
      logger,
      eventEmitter,
      configService: { get: () => ({ ENABLED: true }) },
      prismaRepository: { instance: { findFirst: async () => ({ id: 'instance-id' }) } },
      connectionState: vi.fn(async () => ({ instance: { state: 'close' } })),
      waMonitor: {
        waInstances: {
          gone: {
            instanceId: 'instance-id',
            clearCacheChatwoot: () => {
              throw new Error('chatwoot cache unavailable');
            },
            sendDataWebhook: vi.fn(),
          },
        },
      },
    });

    const result = await controller.deleteInstance({ instanceName: 'gone' });

    expect(result).toEqual(expect.objectContaining({ status: 'SUCCESS' }));
    expect(eventEmitter.emit).toHaveBeenCalledWith('remove.instance', 'gone', 'inner');
  });
});

describe('InstanceController.logout', () => {
  const controllerOf = (waInstances: object) =>
    Object.assign(Object.create(InstanceController.prototype), { logger, waMonitor: { waInstances } });

  it('is not a success for an instance that is not loaded yet, which would connect later', async () => {
    await expect(controllerOf({}).logout({ instanceName: 'waiting' })).rejects.toMatchObject({
      status: 500,
      message: [expect.stringContaining('"waiting"')],
    });
  });

  it('is a success for one that is loaded, connected or not', async () => {
    for (const state of ['open', 'close']) {
      const logoutInstance = vi.fn(async () => undefined);
      const one = { connectionStatus: { state }, logoutInstance };
      expect(await controllerOf({ one }).logout({ instanceName: 'one' })).toMatchObject({ status: 'SUCCESS' });
      expect(logoutInstance).toHaveBeenCalledOnce();
    }
  });
});

describe('WAMonitoringService remove.instance', () => {
  it('drops the instance from memory even when its REMOVE_INSTANCE webhook fails', async () => {
    const eventEmitter = new EventEmitter2();
    const monitor = new WAMonitoringService(
      eventEmitter,
      new ConfigService(),
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    vi.spyOn(monitor, 'cleaningUp').mockResolvedValue(undefined);
    vi.spyOn(monitor, 'cleaningStoreData').mockResolvedValue(undefined);
    monitor.waInstances.gone = {
      sendDataWebhook: vi.fn(async () => {
        throw new Error('webhook down');
      }),
    };

    await eventEmitter.emitAsync('remove.instance', 'gone').catch(() => undefined);

    expect(monitor.waInstances.gone).toBeUndefined();
  });
});
