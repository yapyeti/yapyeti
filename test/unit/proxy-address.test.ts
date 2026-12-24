import Ajv from 'ajv';
import axios from 'axios';
import { type AddressInfo, createServer } from 'net';
import { fetch } from 'undici';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ waMonitor: {} }));

import { ProxyController } from '@api/controllers/proxy.controller';
import { configService } from '@config/env.config';
import { makeProxyAgent, makeProxyAgentUndici } from '@utils/makeProxyAgent';
import { proxySchema } from '@validate/proxy.schema';

const proxy = { host: 'proxy.example.com', port: '8080', protocol: 'http' };

describe('the address of a proxy', () => {
  it.each([
    { port: '80a' },
    { port: '0' },
    { port: '65536' },
    { port: '' },
    { protocol: 'ht tp' },
    { protocol: 'file' },
    { host: 'proxy example' },
    { host: 'proxy.example.com/' },
  ])('is refused with a field that is not valid: %j', (change) => {
    expect(() => makeProxyAgent({ ...proxy, ...change })).toThrow();
    expect(() => makeProxyAgentUndici({ ...proxy, ...change })).toThrow();
  });

  it('keeps the host whatever the credentials have', () => {
    const { proxy: url } = makeProxyAgent({ ...proxy, username: 'user', password: 'p@ss:w/#?' }) as any;
    expect(url.host).toBe('proxy.example.com:8080');
    expect(decodeURIComponent(url.password)).toBe('p@ss:w/#?');
  });

  it('gives a SOCKS proxy the credentials as they were written', async () => {
    const got: string[] = [];
    const server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => {
        socket.write(Buffer.from([5, 2]));
        socket.once('data', (data) => {
          const user = data.subarray(2, 2 + data[1]);
          got.push(user.toString(), data.subarray(3 + data[1]).toString());
          socket.end(Buffer.from([1, 1]));
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = String((server.address() as AddressInfo).port);
    const settings = { host: '127.0.0.1', port, protocol: 'socks5', username: 'us er', password: '100% p@ss' };
    try {
      await fetch('http://example.com', { dispatcher: makeProxyAgentUndici(settings) as any }).catch(() => undefined);
    } finally {
      server.close();
    }
    expect(got).toEqual(['us er', '100% p@ss']);
    expect((makeProxyAgent(settings) as any).proxy).toMatchObject({ userId: 'us er', password: '100% p@ss' });
  });

  it('works without the spaces and line breaks that were pasted with it', () => {
    const pasted = { host: 'proxy.example.com\n', port: '8080 ', username: 'user\n', password: 'pa ss\t\r\n' };
    const http = makeProxyAgent({ ...proxy, ...pasted, protocol: ' http' }) as any;
    expect([http.proxy.host, http.proxy.username, http.proxy.password]).toEqual([
      'proxy.example.com:8080',
      'user',
      'pa%20ss',
    ]);
    const socks = makeProxyAgent({ ...proxy, ...pasted, protocol: 'socks5' }) as any;
    expect(socks.proxy).toMatchObject({ host: 'proxy.example.com', port: 8080, userId: 'user', password: 'pa ss' });
    expect(() => makeProxyAgentUndici({ ...proxy, ...pasted, protocol: 'http\n' })).not.toThrow();
  });

  it.each([1, 2])('is not tested without end: request %i', async (silent) => {
    let expired: () => void;
    const limits: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      const limit = new AbortController();
      expired = () => limit.abort();
      return limit.signal;
    });
    let asked = 0;
    const get = vi.spyOn(axios, 'get').mockImplementation(((_url: string, config: any) => {
      if (++asked < silent) return Promise.resolve({ data: '192.0.2.1' });
      return new Promise((_resolve, reject) =>
        config?.signal?.addEventListener('abort', () => reject(new Error('canceled'))),
      );
    }) as any);
    const works = new ProxyController({} as any, {} as any).testProxy({ ...proxy, host: '192.0.2.10', enabled: true });
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(silent));
    expired?.();
    expect(await Promise.race([works, new Promise((resolve) => setTimeout(resolve, 500, 'waiting'))])).toBe(false);
    for (const limit of limits) expect(limit).toBeLessThanOrEqual(30_000);
    vi.restoreAllMocks();
  });

  it.each([
    [0, 30_000],
    [60_000, 70_000],
    [2 ** 31 - 1, 2 ** 31 - 1],
  ])('is tested for longer than its tunnel can take to open: %i ms', async (CONNECT_TIMEOUT_MS, longest) => {
    const get = configService.get.bind(configService);
    vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
      key === 'PROXY' ? { CONNECT_TIMEOUT_MS } : get(key)) as any);
    const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    vi.spyOn(axios, 'get').mockResolvedValueOnce({ data: '192.0.2.1' }).mockResolvedValueOnce({ data: '192.0.2.10' });
    const controller = new ProxyController({} as any, {} as any);
    expect(await controller.testProxy({ ...proxy, host: '192.0.2.10', enabled: true })).toBe(true);
    expect(limit.mock.calls).toEqual([[30_000], [longest]]);
    vi.restoreAllMocks();
  });

  it('is not saved in a new instance that has the name by the time it is tested', async () => {
    const saved = vi.fn();
    const waInstances: any = { one: {} };
    const controller = new ProxyController({ create: saved } as any, { waInstances } as any);
    vi.spyOn(controller, 'testProxy').mockImplementation(async () => !!(waInstances.one = {}));
    const answer = controller.createProxy({ instanceName: 'one' }, { ...proxy, enabled: true });
    await expect(answer).rejects.toMatchObject({ status: 404 });
    expect(saved).not.toHaveBeenCalled();
  });

  it('is saved without them', async () => {
    const saved = vi.fn();
    const controller = new ProxyController({ create: saved } as any, { waInstances: { one: {} } } as any);
    vi.spyOn(controller, 'testProxy').mockResolvedValue(true);
    const data = { ...proxy, enabled: true, host: ' proxy.example.com\n', port: '8080 ', password: 'pw\n' };
    expect(new Ajv({ strict: false }).compile(proxySchema)(data)).toBe(true);
    await controller.createProxy({ instanceName: 'one' }, data);
    expect(saved.mock.calls[0][1]).toMatchObject({ host: 'proxy.example.com', port: '8080', password: 'pw' });
  });

  it('is not saved without a host', async () => {
    const saved = vi.fn();
    const controller = new ProxyController({ create: saved } as any, { waInstances: { one: {} } } as any);
    const data = { ...proxy, enabled: true, host: '   ' };
    await expect(controller.createProxy({ instanceName: 'one' }, data)).rejects.toMatchObject({ status: 400 });
    expect(saved).not.toHaveBeenCalled();
    await controller.createProxy({ instanceName: 'one' }, { ...data, enabled: false });
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it('takes a password that only looks escaped', () => {
    const { proxy: address } = makeProxyAgent({
      ...proxy,
      protocol: 'socks5',
      username: 'u',
      password: 'x%ffy',
    }) as any;
    expect(address.password).toBe('x%ffy');
  });

  it('works as before with the usual settings', () => {
    const agent = (settings: any) => makeProxyAgent({ ...proxy, ...settings }) as any;
    expect(agent({ username: 'user', password: 'a%40b' }).proxy.password).toBe('a%40b');
    expect(agent({ host: '[2001:db8::1]' }).proxy.host).toBe('[2001:db8::1]:8080');
    expect(agent({ port: 1080, protocol: 'socks5', username: 'user', password: 'p:w' }).proxy).toMatchObject({
      host: 'proxy.example.com',
      port: 1080,
      userId: 'user',
      password: 'p:w',
    });
  });
});

it('the settings take a port and a protocol of a proxy, or nothing when it is turned off', () => {
  const valid = new Ajv({ strict: false }).compile(proxySchema);
  expect(valid({ enabled: true, ...proxy })).toBe(true);
  expect(valid({ enabled: true, ...proxy, protocol: 'SOCKS5' })).toBe(true);
  expect(valid({ enabled: false, host: '', port: '', protocol: '', username: '' })).toBe(true);
  expect(valid({ enabled: true, ...proxy, port: '80a' })).toBe(false);
  expect(valid({ enabled: true, ...proxy, protocol: 'file' })).toBe(false);
});
