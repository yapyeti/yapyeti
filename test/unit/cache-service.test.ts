import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CacheService } from '@api/services/cache.service';
import { LocalCache } from '@cache/localcache';
import { ConfigService } from '@config/env.config';
import { createWaWebVersionResolver } from '@utils/waWebVersionResolver';
import axios from 'axios';

let loose: unknown[];
let logged: string;
const note = (reason: unknown) => void loose.push(reason);
/** Node says that nobody handled a rejection after the promises that were waiting. */
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 10));

beforeEach(() => {
  loose = [];
  logged = '';
  vi.spyOn(console, 'log').mockImplementation((...args) => void (logged += `${args.join(' ')}\n`));
  process.on('unhandledRejection', note);
});
afterEach(() => {
  process.off('unhandledRejection', note);
  vi.restoreAllMocks();
  LocalCache.localCache.flushAll();
});

const localCache = () => new CacheService(new LocalCache(new ConfigService(), 'version-test'));

it('stores the second version when the first request fails without internet, and asks for it once', async () => {
  const cache = localCache();
  let asked = 0;
  const resolve = createWaWebVersionResolver({
    // Nothing listens on port 1: the error of axios, with its request inside.
    fetchSw: () => axios.get('http://127.0.0.1:1/sw.js', { proxy: false }),
    fetchFallback: async () => {
      asked++;
      return { version: [2, 3000, 5], isLatest: false };
    },
    getCache: () => cache,
    embeddedVersion: [2, 1, 1],
    logger: { info: () => undefined },
  });

  const first = await resolve({});
  const second = await resolve({});
  await nextTurn();

  expect(loose).toEqual([]);
  expect(asked).toBe(1);
  expect(await cache.get('baileys_fallback_version')).toEqual({
    version: [2, 3000, 5],
    isLatest: false,
    isEmbedded: true,
    error: { message: expect.stringContaining('ECONNREFUSED'), code: 'ECONNREFUSED' },
  });
  for (const { error } of [first, second]) expect(error).toMatchObject({ code: 'ECONNREFUSED' });
});

it('says in the log what could not be stored, without its key or its content', async () => {
  // Not a mock: it would take the rejection as handled.
  const engine: any = { set: async () => Promise.reject(new Error('no room')) };
  await new CacheService(engine).set('key-of-somebody', 'private');
  await nextTurn();
  expect(loose).toEqual([]);
  expect(logged).toContain('no room');
  expect(logged).not.toMatch(/key-of-somebody|private/);
});

it('does not hold whoever stores something when Redis does not answer', async () => {
  const engine: any = { set: vi.fn(() => new Promise(() => undefined)) };
  const stored = new CacheService(engine).set('key', 'value', 30).then(() => 'went on');
  expect(await Promise.race([stored, nextTurn().then(() => 'held')])).toBe('went on');
  expect(engine.set).toHaveBeenCalledWith('key', 'value', 30);
});
