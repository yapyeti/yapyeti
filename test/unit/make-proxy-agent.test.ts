// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { once } from 'node:events';
import { get } from 'node:http';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { ConfigService, configService } from '@config/env.config';
import { makeProxyAgent, makeProxyAgentUndici } from '@utils/makeProxyAgent';
import { getCodeFromWSError } from 'baileys';
import { request } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

const loopback = '127.0.0.1';
const destination = `http://${loopback}/`;
const shortTimeout = 120;

let cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function startProxy(onConnection: (socket: Socket) => void) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    onConnection(socket);
  });
  server.listen(0, loopback);
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** The proxies of these tests are in this machine. */
function configure(proxy: object, ALLOW_PRIVATE_NETWORK = true) {
  vi.spyOn(configService, 'get').mockImplementation(((key: string) =>
    key === 'OUTBOUND' ? { ALLOW_PRIVATE_NETWORK } : proxy) as any);
}

function configureTimeout(timeout: number) {
  configure({ CONNECT_TIMEOUT_MS: timeout });
}

/**
 * The deadlines run on a simulated clock that only the test moves: with the real one, a busy machine could let them
 * expire before the proxy had read a single byte.
 */
function simulateDeadlines() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // The native one does not go through the global `setTimeout`.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
}

/** Goes past the deadline on both clocks: the idle timeout of a socket is native, so it needs real time. */
async function outliveDeadline() {
  await vi.advanceTimersByTimeAsync(shortTimeout * 2);
  await delay(shortTimeout * 2);
}

const clients = {
  node: (proxyUrl: string) => {
    const agent = makeProxyAgent(proxyUrl);
    cleanups.push(() => agent.destroy());
    return new Promise<number>((resolve, reject) => {
      const req = get(destination, { agent }, (response) => {
        response.resume();
        resolve(response.statusCode!);
      });
      req.on('error', reject);
      cleanups.push(() => void req.destroy());
    });
  },
  undici: async (proxyUrl: string) => {
    const dispatcher = makeProxyAgentUndici(proxyUrl);
    cleanups.push(() => dispatcher.destroy());
    const response = await request(destination, { dispatcher });
    await response.body.dump();
    return response.statusCode;
  },
};

describe('PROXY_CONNECT_TIMEOUT_MS', () => {
  it('is off unless configured, so existing proxies keep their behavior', () => {
    vi.stubEnv('PROXY_CONNECT_TIMEOUT_MS', '');
    expect(new ConfigService().get('PROXY').CONNECT_TIMEOUT_MS).toBe(0);
  });

  it('reads a configured deadline and ignores an invalid one', () => {
    vi.stubEnv('PROXY_CONNECT_TIMEOUT_MS', '15000');
    expect(new ConfigService().get('PROXY').CONNECT_TIMEOUT_MS).toBe(15000);
    vi.stubEnv('PROXY_CONNECT_TIMEOUT_MS', '-1');
    expect(new ConfigService().get('PROXY').CONNECT_TIMEOUT_MS).toBe(0);
  });
});

describe.each([
  ['node', ['http', 'socks', 'socks5']],
  ['undici', ['http', 'socks4', 'socks5']],
] as const)('%s proxy agent', (client, protocols) => {
  beforeEach(simulateDeadlines);

  it.each(protocols)('closes a stalled %s tunnel at the configured deadline', async (protocol) => {
    configureTimeout(shortTimeout);
    let notifyReceived: (data: Buffer) => void;
    let notifyClosed: () => void;
    const received = new Promise<Buffer>((resolve) => (notifyReceived = resolve));
    const closed = new Promise<void>((resolve) => (notifyClosed = resolve));
    const port = await startProxy((socket) => {
      socket.once('data', notifyReceived);
      socket.once('close', notifyClosed);
    });
    const settled = vi.fn();
    const request = clients[client](`${protocol}://${loopback}:${port}`);
    request.then(settled, settled);

    const greeting = await received;
    expect(greeting.length).toBeGreaterThan(0);
    if (protocol === 'http') expect(greeting.toString()).toMatch(/^CONNECT /);

    await vi.advanceTimersByTimeAsync(shortTimeout - 1);
    // Real time for an early rejection to arrive.
    await delay(20);
    expect(settled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(request).rejects.toThrow(/abort|timed?\s*out|timeout/i);
    await closed;
  });

  it.each([shortTimeout, 0])('completes a healthy HTTP tunnel with timeout %i', async (timeout) => {
    configureTimeout(timeout);
    const port = await startProxy((socket) => {
      let headers = '';
      const onData = (data: Buffer) => {
        headers += data.toString();
        if (!headers.includes('\r\n\r\n')) return;

        socket.off('data', onData);
        socket.once('data', async () => {
          await outliveDeadline();
          socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
        });
        const respond = () => socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (timeout) respond();
        else void outliveDeadline().then(respond);
      };
      socket.on('data', onData);
    });

    expect(await clients[client](`http://${loopback}:${port}`)).toBe(204);
  });

  it('keeps a healthy SOCKS5 tunnel open after the deadline', async () => {
    configureTimeout(shortTimeout);
    const port = await startProxy((socket) => {
      socket.once('data', () => {
        socket.once('data', () => {
          socket.once('data', async () => {
            await outliveDeadline();
            socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
          });
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        });
        socket.write(Buffer.from([5, 0]));
      });
    });

    expect(await clients[client](`socks5://${loopback}:${port}`)).toBe(204);
  });
});

describe.each([
  ['node', ['http', 'socks', 'socks5']],
  ['undici', ['http', 'socks4', 'socks5']],
] as const)('%s proxy agent, without a configured deadline', (client, protocols) => {
  it.each(protocols)('cuts a %s proxy whose answer to the connection has no end', async (protocol) => {
    configureTimeout(0);
    let sent = 0;
    let isOpen = true;
    const port = await startProxy((socket) => {
      socket.once('close', () => (isOpen = false));
      socket.once('data', () => {
        if (protocol === 'http') socket.write('HTTP/1.1 200 OK\r\nx: ');
        const more = () => {
          if (socket.destroyed) return;
          sent += 64 * 1024;
          if (socket.write(Buffer.alloc(64 * 1024, 97))) setImmediate(more);
          else socket.once('drain', more);
        };
        more();
      });
    });
    await expect(clients[client](`${protocol}://${loopback}:${port}`)).rejects.toBeDefined();
    await vi.waitFor(() => expect(isOpen).toBe(false));
    expect(sent).toBeLessThan(20 * 1024 * 1024);
  });

  it('closes a stalled HTTP tunnel after half a minute', async () => {
    simulateDeadlines();
    configureTimeout(0);
    let notifyReceived: () => void;
    const received = new Promise<void>((resolve) => (notifyReceived = resolve));
    const port = await startProxy((socket) => void socket.once('data', notifyReceived));
    const settled = vi.fn();
    const request = clients[client](`http://${loopback}:${port}`);
    request.then(settled, settled);
    await received;
    await vi.advanceTimersByTimeAsync(29_000);
    await delay(20);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(request).rejects.toThrow(/abort|timed?\s*out|timeout/i);
  });

  it('sends the user and the password, and gets the whole answer', async () => {
    configureTimeout(0);
    const body = 'x'.repeat(200_000);
    let asked = '';
    const port = await startProxy((socket) => {
      socket.once('data', (data) => {
        asked = data.toString();
        socket.once('data', () => socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`));
        socket.write(`HTTP/1.1 200 Connection Established\r\nx-long: ${'y'.repeat(8000)}\r\n\r\n`);
      });
    });
    expect(await clients[client](`http://user:p%40ss@${loopback}:${port}`)).toBe(200);
    expect(asked).toMatch(/^CONNECT 127\.0\.0\.1:80 /);
    expect(asked).toContain(Buffer.from('user:p@ss').toString('base64'));
  });
});

it('an answer of the proxy that refuses the tunnel arrives, also with a long page', async () => {
  configureTimeout(0);
  const page = 'x'.repeat(100_000);
  const port = await startProxy((socket) => {
    socket.once('data', () => socket.end(`HTTP/1.1 407 Denied\r\nContent-Length: ${page.length}\r\n\r\n${page}`));
  });
  expect(await clients.node(`http://${loopback}:${port}`)).toBe(407);
});

it.each([401, 402, 403, 406, 429, 440])(
  'a proxy that answers %i to the connection is not taken for WhatsApp, which would stop the account',
  async (status) => {
    configureTimeout(0);
    const port = await startProxy((socket) => {
      socket.once('data', () => socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`));
    });
    const client = new WebSocket('ws://127.0.0.1:1', { agent: makeProxyAgent(`http://${loopback}:${port}`) });
    const [error] = await once(client, 'error');
    expect(error.message).toBe(`The proxy answered ${status} to the connection`);
    // What Baileys gives to a connection that failed without an answer of WhatsApp.
    expect(getCodeFromWSError(error)).toBe(500);
  },
);

it.each([407, 502, 503, 504])('a proxy that answers %i, as WhatsApp never refuses an account, keeps its status', async (status) => {
  configureTimeout(0);
  const port = await startProxy((socket) => {
    socket.once('data', () => socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`));
  });
  const client = new WebSocket('ws://127.0.0.1:1', { agent: makeProxyAgent(`http://${loopback}:${port}`) });
  expect(getCodeFromWSError((await once(client, 'error'))[0])).toBe(status);
});

it('carries the socket of WhatsApp through a proxy with user and password', async () => {
  configureTimeout(0);
  const server = new WebSocketServer({ port: 0, host: loopback });
  cleanups.push(() => {
    for (const socket of server.clients) socket.terminate();
    return new Promise((resolve) => server.close(resolve));
  });
  await once(server, 'listening');
  server.on('connection', (socket) => socket.on('message', (data) => socket.send(data)));
  let asked = '';
  const port = await startProxy((socket) => {
    socket.once('data', (data) => {
      asked = data.toString();
      const target = connect((server.address() as AddressInfo).port, loopback, () => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n');
        socket.pipe(target).pipe(socket);
      });
      target.on('error', () => socket.destroy());
    });
  });

  const agent = makeProxyAgent({ protocol: 'http', host: loopback, port: String(port), username: 'u', password: 'p' });
  const client = new WebSocket(`ws://${loopback}:${(server.address() as AddressInfo).port}`, { agent });
  cleanups.push(() => client.terminate());
  await once(client, 'open');
  const sent = Buffer.alloc(300_000, 7);
  client.send(sent);
  expect((await once(client, 'message'))[0].equals(sent)).toBe(true);
  expect(asked).toContain(`Basic ${Buffer.from('u:p').toString('base64')}`);
});

describe('a proxy in the internal network', () => {
  // It says that it is there: it answers whatever comes with an error.
  const start = async () => {
    const seen = vi.fn();
    const port = await startProxy((socket) => {
      seen();
      socket.once('data', () => socket.end('HTTP/1.1 407 Denied\r\nContent-Length: 0\r\n\r\n'));
    });
    return { port, seen };
  };
  const cases = ['http', 'socks5'].flatMap((protocol) =>
    [0, 5000].flatMap((timeout) => [loopback, 'localhost'].map((host) => [protocol, timeout, host] as const)),
  );

  it.each(cases)('is not connected to (%s, deadline %i, %s)', async (protocol, CONNECT_TIMEOUT_MS, host) => {
    const { port, seen } = await start();
    configure({ CONNECT_TIMEOUT_MS }, false);
    const refused = /points to a private or internal network address/;
    await expect(clients.node(`${protocol}://${host}:${port}`)).rejects.toThrow(refused);
    expect(seen).not.toHaveBeenCalled();
  });

  it.each(cases)('is connected to when it is the one of the server (%s, deadline %i, %s)', async (...of) => {
    const [protocol, CONNECT_TIMEOUT_MS, host] = of;
    const { port, seen } = await start();
    configure({ CONNECT_TIMEOUT_MS, HOST: host.toUpperCase(), PORT: String(port) }, false);
    await clients.node(`${protocol}://${host}:${port}`).catch(() => undefined);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('is connected to when the settings of the one of the server have spaces', async () => {
    const { port, seen } = await start();
    configure({ CONNECT_TIMEOUT_MS: 0, HOST: ` ${loopback} `, PORT: ` ${port} ` }, false);
    await clients.node(`http://${loopback}:${port}`).catch(() => undefined);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('is not connected to by another port of the same host', async () => {
    const { port, seen } = await start();
    configure({ CONNECT_TIMEOUT_MS: 0, HOST: loopback, PORT: '1' }, false);
    await expect(clients.node(`http://${loopback}:${port}`)).rejects.toThrow('internal network');
    expect(seen).not.toHaveBeenCalled();
  });
});
