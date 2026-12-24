import { beforeEach, expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => new Set<string>());
vi.mock('@cache/rediscache.client', () => ({
  redisClient: {
    getConnection: () => ({
      // As the client of Redis: a page of keys at a time, some of them repeated.
      scanIterator: async function* ({ MATCH }: any) {
        const literal = MATCH.replace(/[.+^${}()|]/g, '\\$&').replace(/(?<!\\)\*/g, '.*');
        const found = [...stored].filter((key) => new RegExp(`^${literal}$`).test(key));
        yield found.slice(0, 2);
        yield found.slice(1);
      },
      del: async (keys: string[]) => {
        if (keys.some((key) => typeof key !== 'string')) throw new TypeError('Invalid argument type');
        return keys.filter((key) => stored.delete(key)).length;
      },
    }),
  },
}));

import { RedisCache } from '@cache/rediscache';

const config: any = { get: () => ({ REDIS: { PREFIX_KEY: 'evolution' } }) };
const cache = new RedisCache(config, 'chatwoot');
beforeEach(() => {
  stored.clear();
  for (const key of ['one:a', 'one:b', 'one:c', 'two:a']) stored.add(`evolution:chatwoot:${key}`);
  stored.add('evolution:instance:one');
});

it('lists each key once, across the pages', async () => {
  expect(await cache.keys('one')).toEqual(['one:a', 'one:b', 'one:c'].map((key) => `evolution:chatwoot:${key}`));
  expect(await cache.keys()).toHaveLength(4);
});

it('deletes the ones of an instance and no other', async () => {
  expect(await cache.deleteAll('one')).toBe(3);
  expect([...stored]).toEqual(['evolution:chatwoot:two:a', 'evolution:instance:one']);
});

it('the name of an instance is not a pattern', async () => {
  stored.add('evolution:chatwoot:*:a');
  expect(await cache.deleteAll('*')).toBe(1);
  expect(stored.has('evolution:chatwoot:one:a')).toBe(true);
});
