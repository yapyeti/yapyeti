// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { CacheConf, ConfigService, HttpServer, Voip } from '@config/env.config';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('CACHE.LOCAL.TTL', () => {
  it('reads CACHE_LOCAL_TTL, not the Redis TTL', () => {
    vi.stubEnv('CACHE_LOCAL_TTL', '120');
    vi.stubEnv('CACHE_REDIS_TTL', '604800');
    expect(new ConfigService().get<CacheConf>('CACHE').LOCAL.TTL).toBe(120);
  });

  it('falls back to one day when CACHE_LOCAL_TTL is not set', () => {
    vi.stubEnv('CACHE_LOCAL_TTL', undefined);
    vi.stubEnv('CACHE_REDIS_TTL', '604800');
    expect(new ConfigService().get<CacheConf>('CACHE').LOCAL.TTL).toBe(86400);
  });

  it('keeps 0 and falls back to one day on negative or non-numeric values', () => {
    vi.stubEnv('CACHE_LOCAL_TTL', '0');
    expect(new ConfigService().get<CacheConf>('CACHE').LOCAL.TTL).toBe(0);

    for (const value of ['-1', 'abc', '']) {
      vi.stubEnv('CACHE_LOCAL_TTL', value);
      expect(new ConfigService().get<CacheConf>('CACHE').LOCAL.TTL).toBe(86400);
    }
  });
});

describe('SERVER.TYPE', () => {
  it.each([undefined, 'true'])('is always one the API can start, with DOCKER_ENV=%s', (docker) => {
    vi.stubEnv('DOCKER_ENV', docker);
    const type = (value?: string) => {
      vi.stubEnv('SERVER_TYPE', value);
      return new ConfigService().get<HttpServer>('SERVER').TYPE;
    };
    expect([undefined, '', 'http', 'HTTP', 'other'].map(type)).toEqual(Array(5).fill('http'));
    expect(['https', 'HTTPS', ' https '].map(type)).toEqual(Array(3).fill('https'));
  });
});

describe('DEL_INSTANCE', () => {
  it('is a number of minutes, also 1, or off', () => {
    const time = (value?: string) => {
      vi.stubEnv('DEL_INSTANCE', value);
      return new ConfigService().get('DEL_INSTANCE');
    };
    expect(['1', '5', '0', 'false', '', undefined, 'true'].map(time)).toEqual([1, 5, false, false, false, false, true]);
  });
});

describe('SERVER.KEEPALIVE_TIMEOUT', () => {
  const keepAlive = () => new ConfigService().get<HttpServer>('SERVER').KEEPALIVE_TIMEOUT;

  it('defaults above the 90 s idle timeout of pooled clients such as Go net/http', () => {
    vi.stubEnv('SERVER_KEEPALIVE_TIMEOUT', undefined);
    expect(keepAlive()).toBe(95000);
  });

  it('reads SERVER_KEEPALIVE_TIMEOUT in milliseconds', () => {
    vi.stubEnv('SERVER_KEEPALIVE_TIMEOUT', '120000');
    expect(keepAlive()).toBe(120000);
  });

  it('falls back to the default on zero, negative or non-numeric values', () => {
    for (const value of ['0', '-1', 'abc', '']) {
      vi.stubEnv('SERVER_KEEPALIVE_TIMEOUT', value);
      expect(keepAlive()).toBe(95000);
    }
  });
});

describe('VOIP.BRIDGE_CUSHION_MS', () => {
  const cushion = () => new ConfigService().get<Voip>('VOIP').BRIDGE_CUSHION_MS;

  it('is off unless set to a positive number', () => {
    for (const value of [undefined, '', '0', '-300', 'half a second']) {
      vi.stubEnv('VOIP_BRIDGE_CUSHION_MS', value);
      expect(cushion()).toBe(0);
    }
  });

  it('takes the milliseconds given, up to two seconds', () => {
    vi.stubEnv('VOIP_BRIDGE_CUSHION_MS', '600');
    expect(cushion()).toBe(600);
    vi.stubEnv('VOIP_BRIDGE_CUSHION_MS', '60000');
    expect(cushion()).toBe(2_000);
  });
});

describe('VOIP.RECORDINGS_DIR', () => {
  it('is a temporary folder, and the one of earlier versions while it exists', () => {
    const folder = mkdtempSync(join(tmpdir(), 'yapyeti-tmp-'));
    vi.stubEnv('TMPDIR', folder);
    const recordings = () => new ConfigService().get<Voip>('VOIP').RECORDINGS_DIR;
    try {
      expect(recordings()).toBe(join(folder, 'yapyeti-voip'));
      mkdirSync(join(folder, 'ozeon-voip'));
      expect(recordings()).toBe(join(folder, 'ozeon-voip'));
      vi.stubEnv('VOIP_RECORDINGS_DIR', '/recordings');
      expect(recordings()).toBe('/recordings');
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe('Redis on without its address', () => {
  afterEach(() => vi.unstubAllEnvs());
  const cache = (uri: string, local: string, database = 'true') => {
    vi.stubEnv('CACHE_REDIS_ENABLED', 'true');
    vi.stubEnv('CACHE_REDIS_URI', uri);
    vi.stubEnv('CACHE_LOCAL_ENABLED', local);
    vi.stubEnv('DATABASE_SAVE_DATA_INSTANCE', database);
    return new ConfigService().get<any>('CACHE').REDIS.ENABLED;
  };

  it('does not leave the keys of the sessions in the local cache, which a restart empties', () => {
    expect(cache('', 'true')).toBe(false);
  });

  it('leaves them there when no other place keeps the sessions: a number could not be linked', () => {
    expect(cache('', 'true', 'false')).toBe(true);
  });

  it('is on with an address, and without any cache it still says that the address is missing', () => {
    expect(cache('redis://localhost:6379', 'true')).toBe(true);
    expect(cache('', 'false')).toBe(true);
  });
});
