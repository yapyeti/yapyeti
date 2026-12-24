import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
  findUnique: vi.fn(async () => null as any),
  create: vi.fn(async () => ({})),
  update: vi.fn(async () => ({})),
}));
vi.mock('@api/server.module', () => ({ prismaRepository: { session } }));
// As a Redis client would: what each test does with a hash.
const redis = vi.hoisted(() => ({
  hashes: new Map<string, Map<string, string>>(),
  refuses: undefined as Error,
  isFull: false,
}));
vi.mock('@cache/rediscache.client', () => {
  const hash = (name: string) => redis.hashes.get(name) ?? redis.hashes.set(name, new Map()).get(name);
  const orRefuse = async <T>(run: () => T) => {
    if (redis.refuses) throw redis.refuses;
    return run();
  };
  return {
    redisClient: {
      getConnection: () => ({
        hSet: (name: string, field: string, value: string) =>
          orRefuse(() => {
            // Without memory left, Redis still deletes.
            if (redis.isFull) throw new Error('OOM');
            hash(name).set(field, value);
          }),
        hGet: (name: string, field: string) => orRefuse(() => hash(name).get(field)),
        hDel: (name: string, field: string) => orRefuse(() => Number(hash(name).delete(field))),
      }),
    },
  };
});

import { CacheService } from '@api/services/cache.service';
import { RedisCache } from '@cache/rediscache';
import { configService } from '@config/env.config';
import useMultiFileAuthStatePrisma from '@utils/use-multi-file-auth-state-prisma';
import { AuthStateProvider } from '@utils/use-multi-file-auth-state-provider-files';
import { useMultiFileAuthStateRedisDb } from '@utils/use-multi-file-auth-state-redis-db';

const full = () => new Error("OOM command not allowed when used memory > 'maxmemory'.");
const phone = '34600123456';
const keys = { session: { [`${phone}.0`]: new Uint8Array([1, 2, 3]) } };
const cache = () => new CacheService(new RedisCache(configService, 'instance'));
let logged = '';

beforeEach(() => {
  logged = '';
  redis.hashes.clear();
  redis.refuses = undefined;
  redis.isFull = false;
  vi.spyOn(console, 'log').mockImplementation((...args) => void (logged += args.map((arg) => inspect(arg)).join(' ')));
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
    key === 'CACHE' ? { REDIS: { ENABLED: true, PREFIX_KEY: 'evolution', TTL: 1 } } : get(key)) as any);
});
afterEach(() => void vi.restoreAllMocks());

describe.each([
  ['database and Redis', () => useMultiFileAuthStatePrisma('one', cache())],
  ['Redis', () => useMultiFileAuthStateRedisDb('one', cache())],
])('the keys of a session kept in %s', (_name, open) => {
  it('are read back as they were stored', async () => {
    const { state } = await open();
    await state.keys.set(keys);

    const read = await state.keys.get('session', [`${phone}.0`]);
    expect(Buffer.from(read[`${phone}.0`])).toEqual(Buffer.from([1, 2, 3]));
    // The format that linked numbers already have there: text inside text.
    const stored = redis.hashes.get('evolution:instance:one').get(`session-${phone}.0`);
    expect(JSON.parse(JSON.parse(stored))).toEqual({ type: 'Buffer', data: 'AQID' });
  });

  it('are not taken for stored when Redis refuses them, and the log says it without the number', async () => {
    const { state } = await open();
    redis.refuses = full();

    await expect(state.keys.set(keys)).rejects.toThrow('OOM');
    expect(logged).toContain('keys of the session one were not stored');
    expect(logged).not.toContain(phone);
  });

  it('are not deleted while the ones that replace them are not stored', async () => {
    const { state } = await open();
    await state.keys.set(keys);
    // As Baileys does when a chat changes its address.
    const moved = { session: { [`${phone}.0`]: null, '1234_1.0': new Uint8Array([1, 2, 3]) } };
    const stored = async () => Object.entries(await state.keys.get('session', [`${phone}.0`, '1234_1.0']));
    const present = async () => (await stored()).filter(([, value]) => value).map(([id]) => id);

    redis.isFull = true;
    await expect(state.keys.set(moved)).rejects.toThrow('OOM');
    expect(await present()).toEqual([`${phone}.0`]);

    redis.isFull = false;
    await state.keys.set(moved);
    expect(await present()).toEqual(['1234_1.0']);
  });
});

it('with Redis on and no address for it, the keys are not taken for stored', async () => {
  const { state } = await useMultiFileAuthStatePrisma('one', new CacheService(undefined));
  await expect(state.keys.set(keys)).rejects.toThrow('CACHE_REDIS_URI');
});

it('what is only a cache still works without Redis', async () => {
  redis.refuses = full();
  await expect(cache().hSet('web', 'version', [2, 3000, 1])).resolves.toBeUndefined();
  expect(await cache().hGet('web', 'version')).toBeNull();
});

it('a Redis that fails while the session is read does not start an empty one over it', async () => {
  const first = await useMultiFileAuthStateRedisDb('one', cache());
  await first.saveCreds();
  redis.refuses = full();
  await expect(useMultiFileAuthStateRedisDb('one', cache())).rejects.toThrow('OOM');

  redis.refuses = undefined;
  const again = await useMultiFileAuthStateRedisDb('one', cache());
  expect(again.state.creds.registrationId).toBe(first.state.creds.registrationId);
});

it('credentials that the database refuses are not taken for stored', async () => {
  const { saveCreds } = await useMultiFileAuthStatePrisma('one', cache());
  session.create.mockRejectedValueOnce(new Error('disk full'));
  await expect(saveCreds()).rejects.toThrow('disk full');
});

describe('the keys of a session kept in the file server', () => {
  const files = (answers: object) => ({ create: async () => [{ status: 200 }], ...answers }) as any;
  const missing = async () => [{ status: 404 }, new Error('Not found')];

  it('are not taken for stored when it refuses them', async () => {
    const write = async () => [{ status: 507 }, new Error('No space left')];
    const { state } = await new AuthStateProvider(files({ read: missing, write })).authStateProvider('one');
    await expect(state.keys.set(keys)).rejects.toThrow('No space left');

    // As axios throws it: Baileys writes to the log all that the error has.
    const config = { headers: { apikey: 'the-global-key' }, data: 'the-keys' };
    const refused = async () => [undefined, Object.assign(new Error('timeout'), { config })];
    const other = await new AuthStateProvider(files({ read: missing, write: refused })).authStateProvider('one');
    const error = await other.state.keys.set(keys).catch((thrown: Error) => thrown);
    expect(inspect(error, { depth: 9 }) + logged).not.toMatch(/the-global-key|the-keys/);
  });

  it('are not deleted while the ones that replace them are not stored', async () => {
    const write = async () => [{ status: 507 }, new Error('No space left')];
    const remove = vi.fn(async () => [{ status: 200 }]);
    const { state } = await new AuthStateProvider(files({ read: missing, write, delete: remove })).authStateProvider(
      'one',
    );
    const moved = { session: { old: null as any, new: new Uint8Array([1]) } };
    await expect(state.keys.set(moved)).rejects.toThrow('No space left');
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([undefined, 401, 500, 503])('are not replaced with an empty session when it answers %s', async (status) => {
    const read = async () => [{ status }, new Error('no session')];
    await expect(new AuthStateProvider(files({ read })).authStateProvider('one')).rejects.toThrow('no session');
  });

  it('are not taken for missing when it does not open the folder, and the reason has no key', async () => {
    const config = { headers: { apikey: 'the-global-key' } };
    const refused = Object.assign(new Error('connect ECONNREFUSED files.internal:5656'), { config });
    const create = async () => [{ status: 500 }, refused];
    const error = await new AuthStateProvider(files({ create }))
      .authStateProvider('one')
      .catch((thrown: Error) => thrown);
    // The API answers with it: where the file server is, only in the log.
    expect(error).toMatchObject({ message: 'Session not opened on the file server' });
    expect(logged).toContain('files.internal');
    expect(inspect(error, { depth: 9 }) + logged).not.toContain('the-global-key');
  });

  it.each([400, 404])('start empty for a new instance, whose file does not exist: %s', async (status) => {
    const read = async () => [{ status }, new Error('no such file')];
    const { state } = await new AuthStateProvider(files({ read })).authStateProvider('new');
    expect(state.creds.registered).toBe(false);
  });
});
