import { EventEmitter2 } from 'eventemitter2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const init = vi.hoisted(() => vi.fn());
const setEvents = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@api/server.module', () => ({
  channelController: { init },
  eventManager: { setInstance: setEvents },
}));

import { InstanceController } from '@api/controllers/instance.controller';
import { ProxyController } from '@api/controllers/proxy.controller';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService } from '@config/env.config';

const logger = { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), verbose: vi.fn() };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
function held<T>() {
  let release: (value: T) => void;
  let fail: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => ((release = resolve), (fail = reject)));
  return { promise, release: (value?: T) => release(value), fail: (error: Error) => fail(error) };
}

let monitor: any;
let controller: any;
let rows: string[];
beforeEach(() => {
  const config = new ConfigService();
  const get = config.get.bind(config);
  vi.spyOn(config, 'get').mockImplementation(((key: any) =>
    key === 'CHATWOOT' ? { ENABLED: false } : get(key)) as any);
  const events = new EventEmitter2();
  const none = {} as any;
  monitor = new WAMonitoringService(events, config, none, none, none, none, none);
  monitor.isLoading = false;
  Object.assign(monitor.logger, { warn: vi.fn(), error: vi.fn() });
  // As the database: a name is of one instance at a time.
  rows = [];
  vi.spyOn(monitor, 'saveInstance').mockImplementation(async ({ instanceName }: any) => {
    if (rows.includes(instanceName)) throw new Error('Unique constraint failed');
    rows.push(instanceName);
  });
  vi.spyOn(monitor, 'cleaningUp').mockResolvedValue(undefined);
  vi.spyOn(monitor, 'cleaningStoreData').mockImplementation(async (name) => {
    rows = rows.filter((row) => row !== name);
  });
  init.mockImplementation(({ instanceName }: any) => ({
    instanceName,
    connectionStatus: { state: 'close' },
    setInstance: vi.fn(),
    setProxy: vi.fn(async () => undefined),
    sendDataWebhook: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    logoutInstance: vi.fn(async () => undefined),
  }));
  controller = Object.assign(Object.create(InstanceController.prototype), {
    logger,
    eventEmitter: events,
    configService: config,
    prismaRepository: { instance: { findMany: async () => [], findFirst: async () => null } },
    waMonitor: monitor,
    settingsService: { create: vi.fn(async () => undefined) },
    proxyService: Object.assign(new ProxyController({ create: vi.fn() } as any, monitor), {
      testProxy: vi.fn(async () => true),
    }),
  });
});
afterEach(() => vi.restoreAllMocks());

const proxy = { proxyHost: 'proxy.example.com', proxyPort: '8080', proxyProtocol: 'http' };
const create = (settings: object = {}) =>
  controller.createInstance({ instanceName: 'one', integration: 'WHATSAPP-BAILEYS', ...settings });
const remove = () => controller.deleteInstance({ instanceName: 'one' });

describe('a new instance with the name of one that was deleted', () => {
  it('stays when the connection of the first one, which was slow, fails', async () => {
    const connection = held<void>();
    const open = init.getMockImplementation();
    init.mockImplementationOnce((data: any) => ({ ...open(data), connectToWhatsapp: () => connection.promise }));
    const first = create({ qrcode: true }).catch((error: any) => error);
    await settle();
    await remove();
    await settle();
    expect(rows).toEqual([]);

    await create();
    const current = monitor.waInstances.one;
    connection.fail(new Error('no connection'));
    expect(await first).toMatchObject({ status: 400 });
    await settle();
    expect(monitor.waInstances.one).toBe(current);
    expect(current.stop).not.toHaveBeenCalled();
    expect(rows).toEqual(['one']);
  });

  it('does not get the settings of the first one', async () => {
    const events = held<void>();
    setEvents.mockReturnValueOnce(events.promise);
    const first = create({ msgCall: 'first' }).catch((error: any) => error);
    await settle();
    await remove();
    await settle();
    await create({ msgCall: 'second' });
    events.release();
    expect(await first).toMatchObject({ status: 400 });
    expect(controller.settingsService.create.mock.calls.map(([, { msgCall }]: any) => msgCall)).toEqual(['second']);
  });

  it('stays when a second delete of the first one ends later', async () => {
    await create();
    const slow = held<void>();
    monitor.waInstances.one.logoutInstance.mockResolvedValueOnce(undefined).mockReturnValueOnce(slow.promise);
    const both = [remove(), remove()];
    await settle();
    expect(rows).toEqual([]);

    await create();
    const current = monitor.waInstances.one;
    slow.release();
    // The one that it was asked to delete is no longer there.
    expect(await Promise.all(both)).toEqual(Array(2).fill(expect.objectContaining({ status: 'SUCCESS' })));
    await settle();
    expect(monitor.waInstances.one).toBe(current);
    expect(rows).toEqual(['one']);
  });

  it('stays when the time of the first one ended while it was being logged out', async () => {
    vi.useFakeTimers();
    try {
      monitor.configService.get.mockImplementation(() => 1);
      const slow = held<void>();
      const first = { connectionStatus: { state: 'connecting' }, integration: 'WHATSAPP-BAILEYS', client: {} as any };
      first.client = { logout: () => slow.promise, end: vi.fn() };
      monitor.waInstances.one = first;
      monitor.delInstanceTime('one');
      await vi.advanceTimersByTimeAsync(60_000);
      const current = (monitor.waInstances.one = { connectionStatus: { state: 'close' }, stop: vi.fn() });
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(monitor.waInstances.one).toBe(current);
      expect(current.stop).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('an instance with a proxy', () => {
  it.each([
    ['fails', false],
    ['works', true],
  ])('is not there, for somebody to link it, until its proxy is tested: it %s', async (_what, works) => {
    const tested = held<boolean>();
    controller.proxyService.testProxy.mockReturnValueOnce(tested.promise);
    const created = create({ ...proxy, proxyHost: ' proxy.example.com\n' }).catch((error: any) => error);
    await settle();
    expect(rows).toEqual([]);
    expect(monitor.waInstances.one).toBeUndefined();

    tested.release(works);
    expect((await created).status).toBe(works ? undefined : 400);
    expect(rows).toEqual(works ? ['one'] : []);
    expect(controller.proxyService.testProxy).toHaveBeenCalledOnce();
    if (works)
      expect(monitor.waInstances.one.setProxy).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ enabled: true, host: 'proxy.example.com', port: '8080', protocol: 'http' }),
      );
  });

  it('does not take the name from one that was created while its proxy was tested', async () => {
    const tested = held<boolean>();
    controller.proxyService.testProxy.mockReturnValueOnce(tested.promise);
    const first = create(proxy).catch((error: any) => error);
    await settle();
    await create();
    const current = monitor.waInstances.one;
    tested.release(true);
    expect(await first).toMatchObject({ status: 400 });
    await settle();
    expect(monitor.waInstances.one).toBe(current);
    expect(current.setProxy).not.toHaveBeenCalled();
    expect(rows).toEqual(['one']);
  });
});

describe('an instance that could not be created', () => {
  it('leaves nothing, and its name is free', async () => {
    controller.settingsService.create.mockRejectedValueOnce(new Error('not stored'));
    await expect(create()).rejects.toMatchObject({ status: 400 });
    await settle();
    expect(rows).toEqual([]);
    expect(monitor.waInstances.one).toBeUndefined();
  });

  it('leaves nothing either when it fails before it is loaded', async () => {
    const setInstance = () => {
      throw new Error('bad settings');
    };
    init.mockReturnValueOnce({ instanceName: 'one', setInstance });
    await expect(create()).rejects.toMatchObject({ status: 400 });
    await settle();
    expect(rows).toEqual([]);
  });

  it('does not touch the one that has the name', async () => {
    await create();
    const current = monitor.waInstances.one;
    await expect(create()).rejects.toMatchObject({ status: 400 });
    await settle();
    expect(monitor.waInstances.one).toBe(current);
    expect(rows).toEqual(['one']);
  });
});
