import { EventEmitter2 } from 'eventemitter2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService } from '@config/env.config';

const BAILEYS = 'WHATSAPP-BAILEYS';
const down = () => Object.assign(new Error('no connections left'), { code: 'P2024' });
let monitor: any;
let events: EventEmitter2;
let logged: string;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('DEL_INSTANCE', '5');
  events = new EventEmitter2();
  const none = {} as any;
  monitor = new WAMonitoringService(events, new ConfigService(), none, none, none, none, none);
  vi.unstubAllEnvs();
  logged = '';
  for (const level of ['warn', 'error'])
    vi.spyOn(monitor.logger, level).mockImplementation((text: any) => void (logged += String(text?.message ?? text)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a new instance that nobody links in time', () => {
  it.each([
    ['is logged out and deleted', async () => undefined],
    ['is deleted also when its logout fails', async () => Promise.reject(new Error('Connection Closed'))],
  ])('%s', async (_what, logout) => {
    const removed = vi.fn();
    events.removeAllListeners('remove.instance').on('remove.instance', removed);
    const client = { logout: vi.fn(logout), ws: { close: vi.fn() }, end: vi.fn() };
    monitor.waInstances.one = { connectionStatus: { state: 'connecting' }, integration: BAILEYS, client };
    monitor.delInstanceTime('one');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(client.logout).toHaveBeenCalledOnce();
    expect(removed).toHaveBeenCalledExactlyOnceWith('one', 'inner');
  });

  const linked = { me: { id: '1000:1@s.whatsapp.net' }, account: {} };
  const asked = { me: { id: '1000@s.whatsapp.net' }, pairingCode: 'ABCD1234' };
  it.each([
    ['connecting', linked, false],
    ['close', linked, false],
    ['connecting', asked, true],
    ['close', {}, true],
  ])('in %s with the credentials %j, it is deleted: %s', async (state, creds, isDeleted) => {
    const removed = vi.fn();
    events.removeAllListeners('remove.instance').on('remove.instance', removed);
    const client = { logout: vi.fn(async () => Promise.reject(new Error('Connection Closed'))), end: vi.fn() };
    const instance = { authState: { state: { creds } } };
    monitor.waInstances.one = { connectionStatus: { state }, integration: BAILEYS, client, instance };
    monitor.delInstanceTime('one');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(removed).toHaveBeenCalledTimes(isDeleted ? 1 : 0);
    if (!isDeleted) expect(client.logout).not.toHaveBeenCalled();
  });

  it('stays when it connected once, whatever happens later', async () => {
    const removed = vi.fn();
    events.removeAllListeners('remove.instance').on('remove.instance', removed);
    monitor.waInstances.one = { connectionStatus: { state: 'open' }, integration: BAILEYS };
    monitor.delInstanceTime('one');
    events.emit('open.instance', 'one');
    monitor.waInstances.one.connectionStatus.state = 'close';
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(removed).not.toHaveBeenCalled();
  });

  it('stays when it connected', async () => {
    const removed = vi.fn();
    events.removeAllListeners('remove.instance').on('remove.instance', removed);
    monitor.waInstances.one = { connectionStatus: { state: 'open' }, integration: BAILEYS };
    monitor.delInstanceTime('one');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(removed).not.toHaveBeenCalled();
  });
});

it('a time longer than a timer can have is not an immediate delete', async () => {
  vi.stubEnv('DEL_INSTANCE', '43200');
  const none = {} as any;
  const patient: any = new WAMonitoringService(events, new ConfigService(), none, none, none, none, none);
  vi.unstubAllEnvs();
  const removed = vi.fn();
  events.removeAllListeners('remove.instance').on('remove.instance', removed);
  patient.waInstances.one = { connectionStatus: { state: 'close' }, integration: BAILEYS };
  patient.delInstanceTime('one');
  await vi.advanceTimersByTimeAsync(24 * 3_600_000);
  expect(removed).not.toHaveBeenCalled();
  patient.clearDelInstanceTime('one');
});

describe('an instance that is being deleted, while its webhook does not answer', () => {
  const one = () => ({
    sendDataWebhook: vi.fn(() => new Promise(() => undefined)),
    stop: vi.fn(async () => undefined),
  });

  it('is stopped and deleted without waiting for whoever is told', async () => {
    const cleaned = vi.spyOn(monitor, 'cleaningUp').mockResolvedValue(undefined);
    const wiped = vi.spyOn(monitor, 'cleaningStoreData').mockResolvedValue(undefined);
    const deleted = (monitor.waInstances.one = one());
    events.emit('remove.instance', 'one', 'inner');
    expect(deleted.stop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(deleted.sendDataWebhook).toHaveBeenCalledOnce();
    expect(cleaned).toHaveBeenCalledOnce();
    expect(wiped).toHaveBeenCalledOnce();
    expect(monitor.waInstances.one).toBeUndefined();
  });

  it('is deleted once, and a new one with its name stays', async () => {
    let end: () => void;
    vi.spyOn(monitor, 'cleaningUp').mockResolvedValue(undefined);
    const wiped = vi
      .spyOn(monitor, 'cleaningStoreData')
      .mockImplementation(() => new Promise<void>((resolve) => (end = resolve)));
    monitor.waInstances.one = one();
    events.emit('remove.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(0);
    events.emit('remove.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(0);
    expect(wiped).toHaveBeenCalledOnce();

    // Its row is gone, so the name is free just before the end.
    const another = (monitor.waInstances.one = one());
    end();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(monitor.waInstances.one).toBe(another);
    expect(another.stop).not.toHaveBeenCalled();
    events.emit('remove.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(0);
    expect(another.stop).toHaveBeenCalledOnce();
  });
});

describe('the session of an instance that logged out', () => {
  const instance = (statusReason = 401) => ({
    connectionStatus: { state: 'close', statusReason },
    sendDataWebhook: vi.fn(async () => undefined),
    clearCacheChatwoot: vi.fn(),
  });

  it('is deleted without waiting for whoever is told', async () => {
    const cleaned = vi.spyOn(monitor, 'cleaningUp').mockResolvedValue(undefined);
    monitor.waInstances.one = { ...instance(), sendDataWebhook: () => new Promise(() => undefined) };
    events.emit('logout.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(0);
    expect(cleaned).toHaveBeenCalledExactlyOnceWith('one');
  });

  it.each([
    ['the database', down()],
    ['Redis', new Error('Redis did not delete it')],
  ])('is deleted when %s is back', async (_what, error) => {
    const cleaned = vi.spyOn(monitor, 'cleaningUp').mockRejectedValueOnce(error).mockResolvedValue(undefined);
    monitor.waInstances.one = instance();
    events.emit('logout.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cleaned).toHaveBeenCalledTimes(2);
    expect(monitor.waInstances.one.sendDataWebhook).toHaveBeenCalledOnce();
  });

  it('is not deleted later when somebody is linking the instance again', async () => {
    const cleaned = vi.spyOn(monitor, 'cleaningUp').mockRejectedValue(down());
    const one = (monitor.waInstances.one = instance());
    events.emit('logout.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(0);
    one.connectionStatus = { state: 'connecting', statusReason: 200 };
    await vi.advanceTimersByTimeAsync(600_000);
    expect(cleaned).toHaveBeenCalledOnce();
  });

  it.each([
    ['another connection of it closed', {}, (one: any) => (one.client = {})],
    // Neither of them has connected: nothing else tells them apart.
    ['it was deleted and created again', undefined, () => (monitor.waInstances.one = instance())],
  ])('is not deleted later when meanwhile %s', async (_what, client, change) => {
    const cleaned = vi.spyOn(monitor, 'cleaningUp').mockRejectedValue(down());
    const one = (monitor.waInstances.one = { ...instance(), client });
    events.emit('logout.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(0);
    change(one);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(cleaned).toHaveBeenCalledOnce();
  });

  it('that cannot be deleted is said in the log, and it does not try for ever', async () => {
    const cleaned = vi.spyOn(monitor, 'cleaningUp').mockRejectedValue(down());
    monitor.waInstances.one = instance();
    events.emit('logout.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(600_000);
    const tries = cleaned.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(cleaned).toHaveBeenCalledTimes(tries);
    expect(logged).toMatch(/session of "one".*no connections left/);
  });

  it.each([
    [401, 1],
    [402, 0],
    [406, 1],
  ])('closed with %s, it is deleted %s times', async (code, times) => {
    const cleaned = vi.spyOn(monitor, 'cleaningUp').mockResolvedValue(undefined);
    monitor.waInstances.one = instance(code);
    events.emit('logout.instance', 'one', 'inner');
    await vi.advanceTimersByTimeAsync(0);
    expect(cleaned).toHaveBeenCalledTimes(times);
    expect(monitor.waInstances.one.sendDataWebhook).toHaveBeenCalledOnce();
  });
});
