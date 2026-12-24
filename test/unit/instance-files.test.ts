import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EventEmitter2 } from 'eventemitter2';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dirs = vi.hoisted(() => ({ root: '' }));
vi.mock('@config/path.config', async (importOriginal) => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  dirs.root = mkdtempSync(join(tmpdir(), 'instance-files-'));
  return {
    ...((await importOriginal()) as any),
    STORE_DIR: join(dirs.root, 'app', 'store'),
    INSTANCE_DIR: join(dirs.root, 'app', 'instances'),
  };
});
vi.mock('@api/server.module', () => ({}));

import { ProviderFiles } from '@api/provider/sessions';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService } from '@config/env.config';
import axios from 'axios';

const recordings = mkdtempSync(join(tmpdir(), 'instance-files-recordings-'));
afterAll(() => [dirs.root, recordings].forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** The monitor of these instances, by name and id. */
function monitorOf(instances: Record<string, string>, provider = false) {
  const config = new ConfigService();
  const get = config.get.bind(config);
  vi.spyOn(config, 'get').mockImplementation(((key: any) => {
    if (key === 'CHATWOOT') return { ENABLED: true };
    if (key === 'VOIP') return { RECORDINGS_DIR: recordings };
    if (key === 'PROVIDER') return { ENABLED: provider, HOST: 'files', PORT: '5656', PREFIX: 'evolution' };
    return get(key);
  }) as any);
  const deleted: string[] = [];
  const row = ({ where }: any) => (instances[where.name] ? { id: instances[where.name], name: where.name } : null);
  const table = { deleteMany: vi.fn(async () => ({ count: 0 })) };
  const prisma = new Proxy(
    {},
    {
      get: (_target, model) =>
        model === 'instance'
          ? {
              findFirst: async (q: any) => row(q),
              findMany: async () => [],
              groupBy: async () => [],
              update: async (q: any) => row(q),
              delete: async (q: any) => deleted.push(q.where.name),
            }
          : table,
    },
  );
  const cache = { delete: vi.fn(async (): Promise<number | undefined> => 1) };
  const events = new EventEmitter2();
  const files = new ProviderFiles(config);
  const monitor = new WAMonitoringService(events, config, prisma as any, files, cache as any, {} as any, {} as any);
  return { deleted, cache, events, monitor };
}

/** Deletes an instance as the API does, over these ones. */
async function remove(name: string, instances: Record<string, string>, provider = false, inRedis?: number | null) {
  const { deleted, cache, events, monitor } = monitorOf(instances, provider);
  if (inRedis === null) cache.delete.mockResolvedValue(undefined);
  const warned: string[] = [];
  vi.spyOn((monitor as any).logger, 'warn').mockImplementation((text) => void warned.push(String(text)));
  await events.emitAsync('remove.instance', name);
  return { deleted, cache, warned };
}

const file = (...path: string[]) => {
  const full = join(dirs.root, 'app', ...path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, 'x');
  return full;
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('the files of a deleted instance', () => {
  it('go away, and the ones of another instance stay', async () => {
    const own = [file('store', 'chatwoot', 'one', 'a.png'), file('instances', 'id-one', 'creds.json')];
    const others = [file('store', 'chatwoot', 'one more', 'a.png'), file('instances', 'id-one-more', 'creds.json')];

    const { deleted } = await remove('one', { one: 'id-one', 'one more': 'id-one-more' });

    expect(own.map(existsSync)).toEqual([false, false]);
    expect(others.map(existsSync)).toEqual([true, true]);
    expect(deleted).toEqual(['one']);
  });

  it.each(['..', '../..', '../../..', 'x/../../..', 'x/../other', '.'])(
    'an older one called %j is deleted, and nothing outside its folder',
    async (name) => {
      const others = [
        file('server.js'),
        file('store', 'other.txt'),
        file('store', 'chatwoot', 'other', 'a.png'),
        file('instances', 'id-other', 'creds.json'),
      ];
      const { deleted } = await remove(name, { [name]: 'id-old', other: 'id-other' });
      expect(others.map(existsSync)).toEqual([true, true, true, true]);
      expect(deleted).toEqual([name]);
    },
  );

  it('the file server deletes its session, which it keeps under the id', async () => {
    const asked = vi.spyOn(axios, 'delete').mockResolvedValue({ status: 200 });
    await remove('../one', { '../one': 'id-one' }, true);
    expect(asked.mock.calls.map(([url]) => url)).toEqual(['http://files:5656/session/evolution/id-one']);
  });

  it('the log says which folder is left when the file server does not delete it', async () => {
    vi.spyOn(axios, 'delete').mockRejectedValue(new Error('disk'));
    const { deleted, warned } = await remove('one', { one: 'id-one' }, true);
    expect(deleted).toEqual(['one']);
    expect(warned.join()).toContain('evolution/id-one');
  });

  it('the file server keeps the session of one that only closed', async () => {
    const asked = vi.spyOn(axios, 'delete').mockResolvedValue({ status: 200 });
    const { events } = monitorOf({ one: 'id-one' }, true);
    await events.emitAsync('logout.instance', 'one');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).not.toHaveBeenCalled();
  });

  it('a file server that does not answer does not hold the notices of a logout', async () => {
    const asked = vi.spyOn(axios, 'delete').mockResolvedValue({ status: 200 });
    await remove('one', { one: 'id-one' }, true);
    expect(asked.mock.calls[0][1].timeout).toBeLessThanOrEqual(5000);
    expect(asked.mock.calls[0][1].timeout).toBeGreaterThan(0);
  });
});

it('an instance called like the id of another one does not take the session of that one with it', async () => {
  vi.stubEnv('CACHE_REDIS_ENABLED', 'true');
  vi.stubEnv('CACHE_REDIS_SAVE_INSTANCES', 'true');
  const { cache } = await remove('id-other', { 'id-other': 'id-own', other: 'id-other' });
  vi.unstubAllEnvs();
  expect(new Set(cache.delete.mock.calls.flat())).toEqual(new Set(['id-own']));
});

it('a logout deletes the session in Redis also when the database does not keep the instances', async () => {
  vi.stubEnv('CACHE_REDIS_ENABLED', 'true');
  vi.stubEnv('CACHE_REDIS_SAVE_INSTANCES', 'true');
  vi.stubEnv('DATABASE_SAVE_DATA_INSTANCE', 'false');
  const { cache, monitor } = monitorOf({ one: 'id-one' });
  vi.unstubAllEnvs();
  await monitor.cleaningUp('one');
  expect(cache.delete.mock.calls).toEqual([['id-one']]);
});

describe('when Redis does not delete the session', () => {
  beforeEach(() => {
    vi.stubEnv('CACHE_REDIS_ENABLED', 'true');
    vi.stubEnv('CACHE_REDIS_URI', 'redis://localhost:6379');
    vi.stubEnv('CACHE_REDIS_SAVE_INSTANCES', 'true');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('whoever cleans up after a logout knows it, and tries again', async () => {
    const { cache, monitor } = monitorOf({ one: 'id-one' });
    cache.delete.mockResolvedValue(undefined);
    await expect(monitor.cleaningUp('one')).rejects.toThrow('Redis');
    cache.delete.mockResolvedValue(0);
    await monitor.cleaningUp('one');
  });

  it('it is not waited for without end', async () => {
    vi.useFakeTimers();
    const { cache, monitor } = monitorOf({ one: 'id-one' });
    cache.delete.mockReturnValue(new Promise(() => undefined));
    const cleaned = monitor.cleaningUp('one').catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await cleaned).toContain('Redis');
  });

  it('the log names what a deleted instance leaves, and the instance is deleted', async () => {
    const { deleted, warned } = await remove('one', { one: 'id-one' }, false, null);
    expect(deleted).toEqual(['one']);
    expect(warned.filter((text) => text.includes('Redis') && text.includes('id-one'))).toHaveLength(1);
  });
});

it('a logout deletes the keys in Redis also when the credentials are in the database', async () => {
  vi.stubEnv('CACHE_REDIS_ENABLED', 'true');
  vi.stubEnv('CACHE_REDIS_URI', 'redis://localhost:6379');
  vi.stubEnv('DATABASE_SAVE_DATA_INSTANCE', 'true');
  const { cache, monitor } = monitorOf({ one: 'id-one' });
  vi.unstubAllEnvs();
  await monitor.cleaningUp('one');
  expect(cache.delete.mock.calls).toEqual([['id-one']]);
});

it('at boot, without Redis nor the database, the log says that a restart loses the sessions', async () => {
  vi.stubEnv('CACHE_REDIS_ENABLED', 'true');
  vi.stubEnv('CACHE_REDIS_URI', '');
  vi.stubEnv('CACHE_LOCAL_ENABLED', 'true');
  vi.stubEnv('DATABASE_SAVE_DATA_INSTANCE', 'false');
  const { monitor } = monitorOf({});
  const warn = vi.spyOn((monitor as any).logger, 'warn');
  await monitor.loadInstance();
  vi.unstubAllEnvs();
  expect(warn.mock.calls.flat().join()).toMatch(/only in memory.*restart/);
});

it.each([
  ['1', true],
  ['5', false],
  ['false', false],
])('at boot, DEL_INSTANCE=%s says that it is one minute: %s', async (value, isSaid) => {
  vi.stubEnv('DEL_INSTANCE', value);
  const { monitor } = monitorOf({});
  vi.unstubAllEnvs();
  const warn = vi.spyOn((monitor as any).logger, 'warn');
  await monitor.loadInstance();
  expect(warn.mock.calls.flat().some((text) => String(text).includes('is one minute'))).toBe(isSaid);
});

it.each([
  ['', true],
  ['redis://localhost:6379', false],
])('at boot, Redis on with the address "%s" says that it is not used: %s', async (uri, isSaid) => {
  vi.stubEnv('CACHE_REDIS_ENABLED', 'true');
  vi.stubEnv('CACHE_REDIS_URI', uri);
  vi.stubEnv('CACHE_LOCAL_ENABLED', 'true');
  vi.stubEnv('DATABASE_SAVE_DATA_INSTANCE', 'true');
  const { monitor } = monitorOf({});
  const warn = vi.spyOn((monitor as any).logger, 'warn');
  await monitor.loadInstance();
  vi.unstubAllEnvs();
  expect(warn.mock.calls.flat().some((text) => String(text).includes('CACHE_REDIS_URI'))).toBe(isSaid);
});
