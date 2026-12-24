// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { configService } from '@config/env.config';
import { fetchLatestWaWebVersion } from '@utils/fetchLatestWaWebVersion';
import axios from 'axios';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { anonymousHttps, recordingProxy, withoutInternet } from '../support/recording-proxy';

vi.hoisted(() => (process.env.OUTBOUND_ALLOW_PRIVATE_NETWORK = 'true'));

function memoryCache() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn(async (key: string) => store.get(key)),
    set: vi.fn(async (key: string, value: unknown) => void store.set(key, value)),
    hGet: vi.fn(async (key: string, field: string) => store.get(`${key}:${field}`)),
    hSet: vi.fn(async (key: string, field: string, value: unknown) => void store.set(`${key}:${field}`, value)),
  };
}

afterEach(() => vi.restoreAllMocks());

describe('fetchLatestWaWebVersion', () => {
  it('asks WhatsApp Web once when many instances start at the same time', async () => {
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
      await delay(20);
      return { data: 'self.__swData={"client_revision":1012345678}' };
    });
    const cache = memoryCache();

    const results = await Promise.all(Array.from({ length: 5 }, () => fetchLatestWaWebVersion({}, cache as any)));

    expect(get).toHaveBeenCalledTimes(1);
    expect(results.map((result) => result.version)).toEqual(Array(5).fill([2, 3000, 1012345678]));
  });

  it('does not wait for ever for a proxy that opens the tunnel and says nothing', async () => {
    // The tunnel opens within 25 seconds, and the answer has 10 more. They expire when each request has arrived.
    const get = configService.get.bind(configService);
    vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
      key === 'PROXY' ? { CONNECT_TIMEOUT_MS: 25_000 } : get(key)) as any);
    const expire: Array<() => void> = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const limit = new AbortController();
      if (ms === 35_000) expire.push(() => limit.abort());
      return limit.signal;
    });
    const wait = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: any, ms: number, ...args: any[]) => {
      if (ms === 35_000) expire.push(run);
      return wait(run, ms, ...args);
    }) as any);

    const net = withoutInternet();
    const web = await anonymousHttps(() => void expire.shift()?.());
    const hosts = { 'web.whatsapp.com': web.port, 'raw.githubusercontent.com': web.port };
    const proxy = await recordingProxy('http', hosts);
    try {
      const { host, port } = proxy.settings;
      const result = await fetchLatestWaWebVersion({}, memoryCache() as any, `http://${host}:${port}`);
      expect(result.isLatest).toBe(false);
      expect(proxy.asked).toEqual(['web.whatsapp.com:443', 'raw.githubusercontent.com:443']);
      expect(net.direct).toEqual([]);
    } finally {
      proxy.close();
      web.close();
      net.restore();
    }
  });

  it('asks as before without a proxy', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: '"client_revision":7' });
    await fetchLatestWaWebVersion({}, memoryCache() as any);
    expect(get.mock.calls).toEqual([['https://web.whatsapp.com/sw.js', { responseType: 'json' }]]);
  });
});
