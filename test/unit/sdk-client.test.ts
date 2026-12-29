import { once } from 'events';
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'http';
import type { AddressInfo } from 'net';
import { inspect } from 'util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'zlib';

import {
  YapYeti,
  YapYetiApiError,
  YapYetiConnectionError,
  YapYetiError,
  type YapYetiOptions,
} from '../../sdk/typescript/src';

// The client of sdk/typescript against servers that behave badly. All of them are on this machine.

const apiKey = 'kEy/of+the=owner&1';
const text = { number: '15550100001', text: 'Hello' };

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  vi.restoreAllMocks();
});

async function serve(listener: RequestListener) {
  const requests: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    requests.push(req);
    listener(req, res);
  }).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

const json = (status: number, body: unknown, headers = {}): RequestListener => (_req, res) =>
  void res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
const refusal = (status: number, ...message: unknown[]) =>
  json(status, { status, error: 'Some Error', response: { message } });

async function client(listener: RequestListener, options: Partial<YapYetiOptions> = {}) {
  const { url, requests } = await serve(listener);
  return { yapyeti: new YapYeti({ url, apiKey, ...options }), requests, url };
}
const failureOf = async <T extends YapYetiError>(promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable('it did not fail'),
    (error) => error as T,
  );
const failure = (promise: Promise<unknown>) => failureOf<YapYetiApiError & YapYetiConnectionError>(promise);

/** Everything that a log can take out of an object. */
const printed = (value: unknown) =>
  [
    inspect(value, { depth: null, showHidden: true, getters: true }),
    JSON.stringify(value),
    String(value),
    value instanceof Error ? value.stack : '',
  ].join('\n');
const expectNoKey = (value: unknown) => {
  for (const form of [apiKey, encodeURIComponent(apiKey)]) expect(printed(value)).not.toContain(form);
};

describe('the key', () => {
  it('goes in the header, and does not show when the client is printed', async () => {
    const { yapyeti, requests } = await client(json(201, { key: { id: 'A1' } }));
    expect((await yapyeti.messages.sendText('support', text)).key?.id).toBe('A1');

    expect(requests[0].headers.apikey).toBe(apiKey);
    expect(requests[0].url).toBe('/message/sendText/support');
    expect(yapyeti.messages.sendText).toBeTypeOf('function');
    expectNoKey(yapyeti);
  });

  it('is not in any error, although the server repeats it, nor in the log', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name));
    const encoded = encodeURIComponent(apiKey);
    const answers: RequestListener[] = [
      refusal(401, `The key ${apiKey} is wrong`, { reason: apiKey, [apiKey]: [{ deep: `x${encoded}x` }] }),
      json(500, { message: apiKey }),
      json(400, apiKey),
      (_req, res) => void res.writeHead(502, { 'content-type': 'text/html' }).end(`<p>${'.'.repeat(490)}${apiKey}</p>`),
      (_req, res) => void res.writeHead(500, `No ${apiKey}`).end(),
      (_req, res) => void res.writeHead(200, { 'content-type': `text/${apiKey}` }).end(`<p>${apiKey}</p>`),
      (_req, res) => void res.writeHead(302, { location: `https://example.com/${apiKey}?key=${encoded}` }).end(),
      (req) => void req.socket.end(`HTTP/1.1 ${apiKey}\r\n\r\n`),
      (req) => void req.socket.destroy(),
    ];
    for (const answer of answers) {
      const { yapyeti } = await client(answer, { maxRetries: 0 });
      const error = await failure(yapyeti.messages.sendText('support', text));
      expect(error).toBeInstanceOf(YapYetiError);
      expectNoKey(error);
    }
    const angry = async (_url: unknown, init: RequestInit) => {
      throw Object.assign(new TypeError(`fetch failed ${apiKey}`), { request: init, cause: { code: 'EPIPE', init } });
    };
    const { yapyeti } = await client(json(200, {}), { fetch: angry as typeof fetch });
    const error = await failure(yapyeti.messages.sendText('support', text));
    expect(error).toMatchObject({ reason: 'network', code: 'EPIPE' });
    expectNoKey(error);

    expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
  });

  it('is checked before it is used: the error of fetch would have it inside', () => {
    const url = 'https://example.com';
    for (const wrong of [`${apiKey}\n`, `${apiKey}\nx`, ` ${apiKey}`, `${apiKey}ñ`, '', undefined, 1 as unknown as string]) {
      try {
        new YapYeti({ url, apiKey: wrong });
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(YapYetiError);
        expect(error.message).toContain('`apiKey`');
        expectNoKey(error);
      }
    }
  });

  it('does not travel without encryption, except inside this computer', () => {
    const create = (url: string, allowHttp?: boolean) => () => new YapYeti({ url, apiKey, allowHttp });
    for (const url of ['http://localhost:8080', 'http://127.0.0.1', 'http://127.1:8080', 'http://[::1]:8080', 'https://example.com']) {
      expect(create(url), url).not.toThrow();
    }
    for (const url of ['http://example.com', 'http://127.0.0.1.example.com', 'http://localhost.example.com', 'http://10.0.0.1', 'http://api:8080']) {
      expect(create(url), url).toThrow('without encryption');
      expect(create(url, true), url).not.toThrow();
    }
  });

  it('only accepts the address of a server, and does not repeat a password that is in it', () => {
    for (const url of ['', 'example.com', 'ftp://example.com', 'file:///etc', undefined]) {
      expect(() => new YapYeti({ url, apiKey })).toThrow('`url`');
    }
    for (const url of ['https://user:pa55@example.com', 'https://example.com/?key=pa55', 'https://example.com/#pa55']) {
      expect(() => new YapYeti({ url, apiKey })).toThrow(/^(?!.*pa55).*`url`/);
    }
  });
});

describe('a redirect', () => {
  it.each([301, 302, 303, 307, 308])('%i is not followed, to another site nor to the same one', async (status) => {
    const other = await serve(json(200, []));
    for (const location of [`${other.url}/take`, '/instance/other', '//example.com/x']) {
      const { yapyeti, requests } = await client((_req, res) => void res.writeHead(status, { location }).end());
      const error = await failure(yapyeti.instances.fetchInstances());
      expect(error).toMatchObject({ reason: 'redirect', message: expect.stringContaining('final address') });
      expect(requests).toHaveLength(1);
    }
    expect(other.requests).toHaveLength(0);
  });
});

describe('the names', () => {
  it('stay in their part of the address', async () => {
    const { yapyeti, requests } = await client(json(200, {}));
    const names = ['a?instanceName=b', 'a#b', 'a%2Fb', '%2e%2e', '..%2f..', 'a;b', 'a b', 'ventas-ñ', '...', 'a..b', 'a&b=c'];
    for (const name of names) await yapyeti.instances.connectionState(name);

    const last = requests.map(({ url }) => url.split('/'));
    expect(last.map((parts) => parts.length)).toEqual(names.map(() => 4));
    expect(last.map((parts) => decodeURIComponent(parts[3]))).toEqual(names);
    expect(requests.every(({ url }) => !url.includes('?'))).toBe(true);
  });

  it('that would go to another route are refused, and nothing is sent', async () => {
    const { yapyeti, requests } = await client(json(200, {}));
    const wrong = ['..', '.', '../create', '..\\create', 'a/b', '/', 'a\nb', 'a\0', '\ud800', '', undefined, null, {}, 1] as string[];
    for (const name of wrong) {
      const error = await failure(yapyeti.instances.delete(name));
      expect(error, String(name)).toBeInstanceOf(YapYetiError);
      expect(error.message).toContain('`instanceName`');
      expect((await failure(yapyeti.openai.delete('support', name))).message).toContain('`openaiBotId`');
    }
    expect(requests).toHaveLength(0);
  });
});

describe('an answer', () => {
  it('that says no has its status and its reasons', async () => {
    const { yapyeti } = await client(refusal(400, 'instance requires property "text"', 'and something else'));
    const error = await failure(yapyeti.messages.sendText('support', text));
    expect(error).toBeInstanceOf(YapYetiApiError);
    expect(error).toMatchObject({
      name: 'YapYetiApiError',
      status: 400,
      reasons: ['instance requires property "text"', 'and something else'],
      outcomeUnknown: false,
      body: { error: 'Some Error' },
    });
    expect(error.message).toBe(
      'POST /message/sendText/{instanceName} answered 400: instance requires property "text". and something else',
    );
  });

  it('says whether it may have been done', async () => {
    const outcomes: [RequestListener, boolean][] = [
      [refusal(504, 'Could not send', { code: 408, reason: 'Timed Out', outcomeUnknown: true }), true],
      [refusal(503, 'Could not send', { code: 428, reason: 'Connection Closed', nothingSent: true }), false],
      [refusal(500, 'Something failed'), true],
      [(_req, res) => void res.writeHead(504).end('<html>'), true],
      [refusal(429, 'perDay: full'), false],
      [refusal(404, 'The "support" instance does not exist'), false],
    ];
    for (const [answer, outcomeUnknown] of outcomes) {
      const { yapyeti } = await client(answer);
      expect(await failure(yapyeti.messages.sendText('support', text))).toMatchObject({ outcomeUnknown });
    }
  });

  it('that is not JSON is an error, except where it is a text', async () => {
    const page: RequestListener = (_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Welcome</html>');
    const { yapyeti } = await client(page);
    const error = await failure(yapyeti.chats.findChats('support'));
    expect(error).toMatchObject({ reason: 'not-json', message: expect.stringContaining('text/html') });
    expect(printed(error)).not.toContain('Welcome');
    expect(await yapyeti.server.metrics()).toBe('<html>Welcome</html>');
  });

  it('of a route where another service writes is read as JSON too', async () => {
    const { yapyeti } = await client(json(200, { status: 'success' }));
    expect(await yapyeti.incoming.receiveMeta({ object: 'whatsapp_business_account', entry: [] })).toEqual({ status: 'success' });
  });

  it('that is empty is nothing', async () => {
    const { yapyeti } = await client((_req, res) => void res.end());
    expect(await yapyeti.incoming.receiveEvolution({ numberId: '1' })).toBeUndefined();
  });

  it('that never ends is cut at the limit, compressed or not', async () => {
    const chunk = Buffer.alloc(64 * 1024, ' ');
    const endless: RequestListener = (_req, res) => {
      const more = () => {
        while (!res.destroyed && res.write(chunk));
      };
      res.on('drain', more);
      more();
    };
    const bomb = gzipSync(Buffer.alloc(20 * 1024 * 1024, ' '));
    const compressed: RequestListener = (_req, res) => void res.writeHead(200, { 'content-encoding': 'gzip' }).end(bomb);
    expect(bomb.length).toBeLessThan(100_000);

    for (const answer of [endless, compressed]) {
      const { yapyeti, requests } = await client(answer, { maxAnswerBytes: 1024 * 1024 });
      const error = await failure(yapyeti.chats.findChats('support'));
      expect(error).toMatchObject({ reason: 'too-large', message: expect.stringContaining('maxAnswerBytes') });
      expect(requests).toHaveLength(1);
      await vi.waitFor(() => expect(requests[0].socket.destroyed || answer === compressed).toBe(true));
    }
    const { yapyeti } = await client(compressed, { maxAnswerBytes: 10 });
    const whole = yapyeti.server.metrics({ maxAnswerBytes: 21 * 1024 * 1024 });
    expect(await whole).toHaveLength(20 * 1024 * 1024);
  });

  it('that is an endless or a very deep error still says its status', async () => {
    const deep = `{"message":${'['.repeat(200_000)}${']'.repeat(200_000)}}`;
    const large = JSON.stringify({ message: 'x'.repeat(2 * 1024 * 1024) });
    for (const body of [deep, large]) {
      const { yapyeti } = await client((_req, res) => void res.writeHead(400).end(body));
      expect(await failure(yapyeti.messages.sendText('support', text))).toMatchObject({ status: 400 });
    }
  });
});

describe('a server that does not answer', () => {
  const silent: RequestListener = () => undefined;
  const halfway: RequestListener = (_req, res) => void res.writeHead(200).write('{"half":');

  it.each([
    ['says nothing', silent],
    ['stops in the middle', halfway],
  ])('and %s ends when its time does, and is not asked again', async (_name, answer) => {
    const { yapyeti, requests } = await client(answer, { timeoutMs: 100 });
    const read = await failure(yapyeti.chats.findChats('support'));
    expect(read).toBeInstanceOf(YapYetiConnectionError);
    expect(read).toMatchObject({ reason: 'timeout', outcomeUnknown: false, message: expect.stringContaining('100 ms') });

    const sent = await failure(yapyeti.messages.sendText('support', text, { timeoutMs: 50 }));
    expect(sent).toMatchObject({ reason: 'timeout', outcomeUnknown: true, message: expect.stringContaining('50 ms') });
    // With the machine busy, the time can end before one arrives.
    expect(requests.length).toBeLessThanOrEqual(2);
  });

  it('is left when the caller cancels, and nothing of the call stays in the signal', async () => {
    const { yapyeti, requests } = await client(silent);
    const controller = new AbortController();
    const { signal } = controller;
    const [added, removed] = [vi.spyOn(signal, 'addEventListener'), vi.spyOn(signal, 'removeEventListener')];

    const pending = failure(yapyeti.messages.sendText('support', text, { signal }));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    controller.abort(new Error(apiKey));
    const error = await pending;
    expect(error).toMatchObject({ reason: 'aborted', outcomeUnknown: true });
    expectNoKey(error);
    expect(removed).toHaveBeenCalledTimes(added.mock.calls.length);

    const late = await failure(yapyeti.messages.sendText('support', text, { signal }));
    expect(late).toMatchObject({ reason: 'aborted', outcomeUnknown: false });
    expect(requests).toHaveLength(1);
  });

  it('and cuts the connection, may have sent the message', async () => {
    const { yapyeti, requests } = await client((req) => void req.socket.destroy());
    const error = await failure(yapyeti.messages.sendText('support', text));
    expect(error).toMatchObject({ reason: 'network', outcomeUnknown: true });
    expect(requests).toHaveLength(1);
  });

  it('and is not even there, did not get the message', async () => {
    const { url } = await serve(silent);
    servers[0].close();
    await once(servers[0], 'close');
    const yapyeti = new YapYeti({ url, apiKey });
    const error = await failure(yapyeti.messages.sendText('support', text));
    expect(error).toMatchObject({ reason: 'network', code: 'ECONNREFUSED', outcomeUnknown: false });
  });
});

describe('the limits', () => {
  it.each([NaN, 0, -1, Infinity, 2 ** 31, '5'])('of time that a timer cannot wait are refused: %s', async (timeoutMs) => {
    const { yapyeti, requests } = await client(json(200, []));
    const error = await failure(yapyeti.chats.findChats('support', {}, { timeoutMs: timeoutMs as number }));
    expect(error.message).toBe('`timeoutMs` has to be a number, from 1 to 2147483647');
    expect(requests).toHaveLength(0);
  });

  it('of size have to be a number', async () => {
    const { yapyeti } = await client(json(200, []), { maxAnswerBytes: NaN });
    expect((await failure(yapyeti.chats.findChats('support'))).message).toContain('`maxAnswerBytes` has to be a number');
    expect(await yapyeti.chats.findChats('support', {}, { maxAnswerBytes: Infinity })).toEqual([]);
  });
});

describe('the repeats', () => {
  /** Fails the first times, and then answers. */
  const flaky = (times: number, fail: RequestListener): RequestListener => {
    let count = 0;
    return (req, res) => (count++ < times ? fail(req, res) : json(200, { ok: true })(req, res));
  };
  const cut: RequestListener = (req) => void req.socket.destroy();

  it.each([
    ['cuts the connection', cut],
    ['answers 502', refusal(502)],
    ['answers 503', refusal(503)],
    ['answers 429', refusal(429)],
  ])('ask again for what only reads, if the server %s', async (_name, fail) => {
    const { yapyeti, requests } = await client(flaky(2, fail));
    expect(await yapyeti.chats.findMessages('support', { where: {} })).toEqual({ ok: true });
    expect(requests).toHaveLength(3);

    const { yapyeti: other, requests: seen } = await client(flaky(3, fail));
    await failure(other.instances.connectionState('support'));
    expect(seen).toHaveLength(3);
  });

  it('never send a message or place a call twice, whatever happens', async () => {
    const changes: ((yapyeti: YapYeti) => Promise<unknown>)[] = [
      (yapyeti) => yapyeti.messages.sendText('support', text),
      (yapyeti) => yapyeti.messages.sendMedia('support', { number: '1', mediatype: 'image', media: 'x' }),
      (yapyeti) => yapyeti.calls.place('support', { number: '15550100001' }),
      (yapyeti) => yapyeti.calls.offer('support', { number: '15550100001', callDuration: 3 }),
      (yapyeti) => yapyeti.instances.create({ instanceName: 'support' }),
      (yapyeti) => yapyeti.instances.connect('support'),
      (yapyeti) => yapyeti.groups.acceptInviteCodeByGet('support', { inviteCode: 'x' }),
    ];
    for (const change of changes) {
      for (const fail of [cut, refusal(429), refusal(502), refusal(503), refusal(504)]) {
        const { yapyeti, requests } = await client(flaky(1, fail), { maxRetries: 5 });
        await failure(change(yapyeti));
        expect(requests).toHaveLength(1);
      }
    }
  });

  it('send again what the server refused before doing anything, because it was starting', async () => {
    const message = ['The "support" instance is not loaded yet, and nothing was done', { nothingSent: true }];
    const starting = (status: number, headers = {}) => json(status, { status, response: { message } }, headers);
    const wait = { 'retry-after': '0' };

    const { yapyeti, requests } = await client(flaky(2, starting(503, wait)));
    expect(await yapyeti.messages.sendText('support', text)).toEqual({ ok: true });
    expect(requests).toHaveLength(3);

    const never = await client(starting(503, wait), { maxRetries: 0 });
    expect(await failure(never.yapyeti.messages.sendText('support', text))).toMatchObject({ outcomeUnknown: false });
    expect(never.requests).toHaveLength(1);

    // Cancelled while it waits: it is known that nothing left.
    const stop = new AbortController();
    const waiting = await client(starting(503, { 'retry-after': '5' }));
    const cancelled = failure(waiting.yapyeti.messages.sendText('support', text, { signal: stop.signal }));
    await vi.waitFor(() => expect(waiting.requests).toHaveLength(1));
    setTimeout(() => stop.abort(), 50);
    expect(await cancelled).toMatchObject({ reason: 'aborted', outcomeUnknown: false });

    // Without all three it is another 503, or the one of a proxy.
    const doubt = json(503, { response: { message: [...message, { outcomeUnknown: true }] } }, wait);
    for (const fail of [starting(503), starting(500, wait), starting(429, wait), json(503, {}, wait), doubt]) {
      const other = await client(flaky(1, fail));
      await failure(other.yapyeti.messages.sendText('support', text));
      expect(other.requests).toHaveLength(1);
    }
  });

  it('do not insist when the server said no', async () => {
    for (const status of [400, 401, 403, 404, 500]) {
      const { yapyeti, requests } = await client(refusal(status));
      await failure(yapyeti.chats.findChats('support'));
      expect(requests).toHaveLength(1);
    }
  });

  it('do not come back all at once after what the server asks for, and never before', async () => {
    const waits: number[] = [];
    const later = vi.spyOn(globalThis, 'setTimeout');
    for (const random of [0, 0.5, 0.999]) {
      vi.spyOn(Math, 'random').mockReturnValue(random);
      later.mockClear();
      const { yapyeti } = await client(flaky(1, json(429, {}, { 'retry-after': '1' })));
      await yapyeti.chats.findChats('support');
      waits.push(...later.mock.calls.map(([, ms]) => Number(ms)).filter((ms) => ms >= 1000 && ms <= 1200));
    }
    expect(waits.map(Math.round)).toEqual([1000, 1100, 1200]);
  });

  it('wait what the server asks for, unless there is no time for it', async () => {
    const { yapyeti, requests } = await client(flaky(1, json(429, {}, { 'retry-after': '1' })));
    const start = performance.now();
    await yapyeti.chats.findChats('support');
    expect(performance.now() - start).toBeGreaterThan(950);
    expect(requests).toHaveLength(2);

    const { yapyeti: other, requests: seen } = await client(json(429, {}, { 'retry-after': '3600' }));
    const error = await failure(other.chats.findChats('support'));
    expect(error).toMatchObject({ status: 429, retryAfter: 3600 });
    expect(seen).toHaveLength(1);
  });
});
