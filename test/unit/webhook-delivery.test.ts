import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { bus } = vi.hoisted(() => ({ bus: { emit: undefined as any } }));
vi.mock('@api/server.module', () => ({ eventManager: { emit: (event: any) => bus.emit(event) } }));

import { EventManager } from '@api/integrations/event/event.manager';
import { WebhookController } from '@api/integrations/event/webhook/webhook.controller';
import { ChannelStartupService } from '@api/services/channel.service';
import { Events } from '@api/types/wa.types';
import { configService } from '@config/env.config';

type Hit = { body: any; at: number; token?: string; path?: string; time?: string };
let hits: Hit[] = [];
let answer: (res: ServerResponse, hit: Hit) => void;
let url: string;
let logged: string[];
let server: ReturnType<typeof createServer>;
let stopServer: () => Promise<unknown>;
let retry: Record<string, unknown>;

beforeEach(async () => {
  hits = [];
  logged = [];
  answer = (res) => res.end();
  retry = { INITIAL_DELAY_SECONDS: 0.2, USE_EXPONENTIAL_BACKOFF: false, MAX_ATTEMPTS: 3 };
  vi.spyOn(console, 'log').mockImplementation((...args) => void logged.push(args.map((arg) => inspect(arg)).join(' ')));
  let isOver = false;
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch (error) {
      // The end of the test cuts what nobody waited for. Any other cut comes from the API, and must be seen.
      if (isOver) return;
      throw error;
    }
    const text = Buffer.concat(chunks).toString();
    const { authorization: token, 'x-timestamp': time } = req.headers as Record<string, string>;
    const hit = { body: text && JSON.parse(text), at: Date.now(), token, path: req.url, time };
    hits.push(hit);
    res.on('error', () => undefined);
    answer(res, hit);
  }).listen(0, '127.0.0.1');
  stopServer = () => {
    isOver = true;
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) => {
    if (key === 'OUTBOUND') return { ALLOW_PRIVATE_NETWORK: true };
    if (key === 'WEBHOOK') return { GLOBAL: {}, EVENTS: {}, REQUEST: { TIMEOUT_MS: 2000 }, RETRY: retry };
    return get(key);
  }) as any);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const name of ['WEBHOOK_PENDING_MAX_EVENTS', 'WEBHOOK_PENDING_MAX_MB']) delete process.env[name];
  await stopServer();
});

const settings = () => ({ enabled: true, url, events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE'] });
function controller(findUnique: (query: any) => Promise<any> = async () => settings()) {
  const waInstances = { one: { instanceId: 'one-id' }, two: { instanceId: 'two-id' } };
  return new WebhookController({ webhook: { findUnique } } as any, { waInstances } as any);
}
const event = (n: number, chat = '1@s.whatsapp.net', extra: any = {}) =>
  ({
    instanceName: 'one',
    origin: 'test',
    event: 'messages.upsert',
    data: { key: { remoteJid: chat }, n },
    local: true,
    ...extra,
  }) as any;
const received = () => hits.map(({ body }) => body.data.n);

describe('the answer of a webhook', () => {
  it('that never ends is cut, and the event is delivered once', async () => {
    let sent = 0;
    let isClosed = false;
    const chunk = Buffer.alloc(1024 * 1024);
    answer = (res) => {
      res.on('close', () => (isClosed = true));
      const more = () => {
        while (!res.destroyed && res.write(chunk)) sent += chunk.length;
        res.once('drain', more);
      };
      more();
    };
    await controller().emit(event(1));
    await vi.waitFor(() => expect(isClosed).toBe(true), 3000);
    expect(received()).toEqual([1]);
    expect(sent).toBeLessThan(20 * chunk.length);
  });

  it('is of the same format as always', async () => {
    await controller().emit(event(1, undefined, { apiKey: 'k', sender: 's', dateTime: 'd', serverUrl: 'u' }));
    expect(hits[0].body).toEqual({
      event: 'messages.upsert',
      instance: 'one',
      data: { key: { remoteJid: '1@s.whatsapp.net' }, n: 1 },
      destination: url,
      date_time: 'd',
      sender: 's',
      server_url: 'u',
      apikey: 'k',
    });
  });
});

describe('the times of a webhook', () => {
  it('are when it happened and when it started to be sent, and do not change when it is tried again', async () => {
    const hook = controller();
    bus.emit = (sent: any) => hook.emit(sent);
    answer = (res) => {
      res.statusCode = hits.length < 3 ? 500 : 200;
      res.end();
    };
    // As the channels raise it: they are the ones that write the date.
    const channel: any = Object.assign(Object.create(ChannelStartupService.prototype), {
      instance: { name: 'one' },
      configService,
    });
    // The first one holds the chat, so the second one waits for its turn to be sent.
    const data = (n: number) => ({ key: { remoteJid: '1@s.whatsapp.net' }, n });
    const before = Date.now();
    const first = channel.sendDataWebhook(Events.MESSAGES_UPSERT, data(1));
    const second = channel.sendDataWebhook(Events.MESSAGES_UPSERT, data(2));
    const raised = Date.now();
    await Promise.all([first, second]);

    expect(received()).toEqual([1, 1, 1, 2]);
    const [tries, later] = [hits.slice(0, 3), hits[3]];
    expect(new Set(tries.map(({ time }) => time)).size).toBe(1);
    expect(new Set(tries.map(({ body }) => body.date_time)).size).toBe(1);

    for (const { time, body } of hits) {
      // Milliseconds since 1970, and the same clock in ISO 8601: both in UTC.
      expect(time).toMatch(/^\d{13}$/);
      expect(body.date_time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(Date.parse(body.date_time)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(body.date_time)).toBeLessThanOrEqual(raised);
      expect(Number(time)).toBeGreaterThanOrEqual(Date.parse(body.date_time));
    }
    expect(Number(tries[0].time)).toBeLessThanOrEqual(tries[0].at);
    expect(Number(later.time)).toBeGreaterThanOrEqual(tries[2].at);
    expect(Number(later.time)).toBeLessThanOrEqual(later.at);
  });
});

describe('the events of a chat', () => {
  it('arrive in order, also when the settings of one take longer to read', async () => {
    let reads = 0;
    const hook = controller(async () => {
      if (++reads === 1) await new Promise((resolve) => setTimeout(resolve, 200));
      return settings();
    });
    await Promise.all([1, 2, 3].map((n) => hook.emit(event(n))));
    expect(received()).toEqual([1, 2, 3]);
  });

  it('arrive in order when one names the chat by its phone and the next one by its LID', async () => {
    answer = (res, { body }) => {
      res.statusCode = body.data.n === 1 && hits.length === 1 ? 500 : 200;
      res.end();
    };
    const hook = controller();
    const key = { remoteJid: '1@s.whatsapp.net', remoteJidAlt: '9@lid' };
    const first = hook.emit(event(1, undefined, { data: { key, n: 1 } }));
    await vi.waitFor(() => expect(hits).toHaveLength(1));
    await Promise.all([
      first,
      hook.emit(event(2, undefined, { event: 'messages.update', data: { remoteJid: '9@lid', n: 2 } })),
    ]);
    expect(received()).toEqual([1, 1, 2]);
  });

  it('wait for one that is tried again', async () => {
    let failures = 1;
    answer = (res) => {
      res.statusCode = failures-- > 0 ? 500 : 200;
      res.end();
    };
    const hook = controller();
    await Promise.all([hook.emit(event(1)), hook.emit(event(2))]);
    expect(received()).toEqual([1, 1, 2]);
  });

  it('do not wait for other chats, nor for other instances', async () => {
    answer = (res, { body }) => {
      if (body.data.n !== 1) res.end();
    };
    const hook = controller();
    void hook.emit(event(1));
    await Promise.all([
      hook.emit(event(2, '2@s.whatsapp.net')),
      hook.emit(event(3, undefined, { instanceName: 'two' })),
    ]);
    expect(received().sort()).toEqual([1, 2, 3]);
  });

  it.each([
    ['nobody asked for', { event: 'contacts.update' }],
    ['has no settings', { event: 'messages.update', instanceName: 'one' }],
  ])('do not pass the one on its way because of another that %s', async (name, extra) => {
    let isBusy = false;
    answer = (res) => {
      expect(isBusy).toBe(false);
      isBusy = true;
      setTimeout(() => {
        isBusy = false;
        res.end();
      }, 150);
    };
    let reads = 0;
    const hook = controller(async () => {
      reads += 1;
      if (name === 'has no settings' && reads === 2) throw new Error('another problem');
      return settings();
    });
    await Promise.all([hook.emit(event(1)), hook.emit(event(2, undefined, extra)), hook.emit(event(3))]);
    expect(received()).toEqual([1, 3]);
  });

  it('are still one at a time when the ones that wait are dropped', async () => {
    process.env.WEBHOOK_PENDING_MAX_EVENTS = '3';
    let onTheirWay = 0;
    let most = 0;
    let areAllSent = () => {};
    const allSent = new Promise<void>((resolve) => (areAllSent = resolve));
    answer = async (res) => {
      most = Math.max(most, ++onTheirWay);
      await allSent;
      setTimeout(() => {
        onTheirWay -= 1;
        res.end();
      }, 200);
    };
    const hook = controller();
    // The first one is on its way until the others have come, however long they take.
    const all = [hook.emit(event(1))];
    await vi.waitFor(() => expect(received()).toEqual([1]));
    for (let n = 2; n <= 8; n++) {
      all.push(hook.emit(event(n)));
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    areAllSent();
    await Promise.all(all);
    expect(most).toBe(1);
    expect(received()).toEqual([1, 7, 8]);
  });

  it('leave one more go every ten seconds while the server does not answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      retry = { INITIAL_DELAY_SECONDS: 3600, USE_EXPONENTIAL_BACKOFF: false, MAX_ATTEMPTS: 3 };
      answer = (res) => {
        res.statusCode = 500;
        res.end();
      };
      const hook = controller();
      for (let n = 1; n <= 5; n++) void hook.emit(event(n, 'slow@s.whatsapp.net'));
      const settle = async () => {
        for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
      };
      for (const expected of [1, 2, 3]) {
        while (hits.length < expected) await settle();
        await vi.advanceTimersByTimeAsync(9000);
        await settle();
        expect(received()).toEqual([1, 2, 3].slice(0, expected));
        await vi.advanceTimersByTimeAsync(1100);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('go on after a while when the server does not answer to one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      retry = { INITIAL_DELAY_SECONDS: 3600, USE_EXPONENTIAL_BACKOFF: false, MAX_ATTEMPTS: 3 };
      answer = (res, { body }) => {
        res.statusCode = body.data.n === 1 ? 500 : 200;
        res.end();
      };
      const hook = controller();
      void hook.emit(event(1));
      const second = hook.emit(event(2));
      while (!hits.length) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(9000);
      expect(received()).toEqual([1]);
      await vi.advanceTimersByTimeAsync(1100);
      vi.useRealTimers();
      await second;
      expect(received()).toEqual([1, 2]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the events that wait', () => {
  const dropped = () => logged.filter((line) => line.includes('dropped') && line.includes('"two"'));
  const countDropped = () =>
    dropped()
      .map((line) => Number(line.match(/(\d+) events dropped from the local webhook of "two"/)?.[1]))
      .reduce((sum, count) => sum + count, 0);

  it.each([
    ['number', 'WEBHOOK_PENDING_MAX_EVENTS', '5', {}],
    ['size', 'WEBHOOK_PENDING_MAX_MB', '5', { base64: 'A'.repeat(1024 * 1024 - 1000) }],
  ])(
    'have a limit of %s, the oldest go first and the log says it without their content',
    async (_n, name, value, extra) => {
      process.env[name] = value;
      let isDown = true;
      const delivered: number[] = [];
      answer = (res, { body }) => {
        if (!isDown) delivered.push(body.data.n);
        res.statusCode = isDown ? 500 : 200;
        res.end();
      };
      retry = { INITIAL_DELAY_SECONDS: 1, USE_EXPONENTIAL_BACKOFF: false, MAX_ATTEMPTS: 5 };
      const hook = controller();
      const chat = (n: number) => `${n}@s.whatsapp.net`;
      const all: Promise<void>[] = [];
      for (let n = 0; n < 20; n++) {
        all.push(
          hook.emit(event(n, chat(n), { instanceName: 'two', data: { key: { remoteJid: chat(n) }, n, ...extra } })),
        );
        await vi.waitFor(() => expect(received()).toContain(n), { interval: 2 });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      // The dropped ones end at once, so nothing keeps their content.
      await Promise.all(all.slice(0, 15));
      isDown = false;
      await Promise.all(all);
      expect(delivered.sort()).toEqual([15, 16, 17, 18, 19]);
      // There is one notice for each second in which some were dropped, and a busy machine takes several.
      await vi.waitFor(() => expect(countDropped()).toBe(15), 3000);
      for (const notice of dropped()) expect(notice).not.toMatch(/AAAA|whatsapp\.net/);
    },
  );

  it('do not drop the ones of the other webhook of their instance', async () => {
    process.env.WEBHOOK_PENDING_MAX_EVENTS = '5';
    const mocked = vi.mocked(configService.get).getMockImplementation();
    const hung = createServer(() => undefined).listen(0, '127.0.0.1');
    await once(hung, 'listening');
    const GLOBAL = { ENABLED: true, URL: `http://127.0.0.1:${(hung.address() as AddressInfo).port}` };
    vi.mocked(configService.get).mockImplementation(((key: any) =>
      key === 'WEBHOOK'
        ? { ...(mocked(key) as object), GLOBAL, EVENTS: { MESSAGES_UPSERT: true }, REQUEST: { TIMEOUT_MS: 60_000 } }
        : mocked(key)) as any);
    const hook = controller();
    for (let n = 0; n < 20; n++) {
      void hook.emit(event(n, `${n}@s.whatsapp.net`));
      await vi.waitFor(() => expect(received()).toContain(n), { interval: 2 });
    }
    hung.closeAllConnections();
    hung.close();
  });

  it('of all the webhooks together have a limit of size', async () => {
    process.env.WEBHOOK_PENDING_MAX_MB = '1';
    answer = () => undefined;
    const waInstances = Object.fromEntries([...Array(7).keys()].map((n) => [`i${n}`, { instanceId: `i${n}` }]));
    const prisma = { webhook: { findUnique: async () => settings() } };
    const hook = new WebhookController(prisma as any, { waInstances } as any);
    const over = new Set<number>();
    for (let n = 0; n < 7; n++) {
      const data = { n, base64: 'A'.repeat(900 * 1024) };
      void hook.emit(event(n, undefined, { instanceName: `i${n}`, data })).then(() => over.add(n));
      await vi.waitFor(() => expect(received()).toContain(n), { interval: 2 });
      // Each one has room for a second one, which the first of the largest has to leave.
      void hook.emit(event(n, undefined, { instanceName: `i${n}`, data: { n, base64: 'A'.repeat(100 * 1024) } }));
    }
    await vi.waitFor(() => expect(over.size).toBeGreaterThan(1));
    expect(over.size).toBeLessThan(7);
  });

  it('of all the webhooks together keep their limit when the largest one has a single event', async () => {
    process.env.WEBHOOK_PENDING_MAX_MB = '1';
    answer = () => undefined;
    const names = ['big', 'a', 'b'];
    const waInstances = Object.fromEntries(names.map((name) => [name, { instanceId: name }]));
    const hook = new WebhookController(
      { webhook: { findUnique: async () => settings() } } as any,
      { waInstances } as any,
    );
    const over = new Set<number>();
    const send = (n: number, instanceName: string, kb: number) =>
      void hook
        .emit(event(n, undefined, { instanceName, data: { n, base64: 'A'.repeat(kb * 1024) } }))
        .then(() => over.add(n));
    send(0, 'big', 3500);
    for (let n = 1; n <= 4; n++) send(n, n % 2 ? 'a' : 'b', 400);
    await vi.waitFor(() => expect(over.size).toBeGreaterThan(0));
    expect(over).not.toContain(0);
  });

  it('one larger than the limit is still delivered', async () => {
    process.env.WEBHOOK_PENDING_MAX_MB = '1';
    await controller().emit(event(1, undefined, { data: { n: 1, base64: 'A'.repeat(3 * 1024 * 1024) } }));
    expect(received()).toEqual([1]);
  });
});

describe('an event that comes while the database is down', () => {
  const down = Object.assign(new Error('Connection terminated unexpectedly'));

  it('waits for the first settings of its instance, with one read for all of them', async () => {
    let isDown = true;
    let reads = 0;
    const hook = controller(async () => {
      reads += 1;
      if (isDown) throw down;
      return settings();
    });
    const all = Promise.all([1, 2, 3].map((n) => hook.emit(event(n))));
    // One for each event, and a second later one for all of them.
    await vi.waitFor(() => expect(reads).toBe(4), 5000);
    expect(hits).toHaveLength(0);
    isDown = false;
    await all;
    expect(received()).toEqual([1, 2, 3]);
  });

  it('counts for the limit of size while it waits', async () => {
    process.env.WEBHOOK_PENDING_MAX_MB = '5';
    let isDown = true;
    const hook = controller(async () => {
      if (isDown) throw down;
      return settings();
    });
    const base64 = 'A'.repeat(1024 * 1024 - 1000);
    const all = [...Array(8).keys()].map((n) =>
      hook.emit(event(n, `${n}@s.whatsapp.net`, { data: { key: { remoteJid: `${n}@s.whatsapp.net` }, n, base64 } })),
    );
    await Promise.all(all.slice(0, 3));
    isDown = false;
    await Promise.all(all);
    expect(received().sort()).toEqual([3, 4, 5, 6, 7]);
  });

  it('never fails for whoever does not wait for it', async () => {
    const hook = controller(async () => {
      throw new Error('another problem');
    });
    await expect(hook.emit(event(1))).resolves.toBeUndefined();
    expect(logged.join()).toContain('another problem');
  });
});

it('a transport that fails or hangs does not keep the event from the others', async () => {
  const manager = new EventManager({} as any, { waInstances: {} } as any);
  const kafka = vi.fn(async () => undefined);
  Object.assign(manager, {
    websocket: { emit: () => Promise.reject(new Error('Connection terminated')) },
    webhook: { emit: () => new Promise(() => undefined) },
    kafka: { emit: kafka },
  });
  void manager.emit(event(1));
  await vi.waitFor(() => expect(kafka).toHaveBeenCalledTimes(1));
  expect(logged.join()).toContain('not sent through websocket');
});

describe('a webhook that is sent again', () => {
  it('has a new token each time', async () => {
    const key = 'a key of the test, long enough';
    answer = (res) => ((res.statusCode = hits.length < 3 ? 500 : 200), res.end());
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 400_000));
    await controller(async () => ({ ...settings(), headers: { jwt_key: key, 'x-own': 'yes' } })).emit(event(1));
    expect(hits).toHaveLength(3);
    const issued = hits.map(({ token }) => JSON.parse(atob(token.split('.')[1])).iat);
    expect(new Set(issued).size).toBe(3);
  });
});

describe('a webhook that redirects', () => {
  const redirect = (status: number) => (res: ServerResponse, hit: Hit) => {
    if (hit.path === '/moved') return res.end();
    res.writeHead(status, { location: `${url}/moved` }).end();
  };

  it.each([301, 302, 303])('with %i is delivered as before, and the log warns once', async (status) => {
    answer = redirect(status);
    const one = controller();
    await one.emit(event(1));
    await one.emit(event(2));
    // Whoever kept the event before it redirects does not get it again.
    expect(hits.map(({ path, body }) => [path, body?.data?.n])).toEqual([['/', 1], ['/moved', undefined], ['/', 2], ['/moved', undefined]]);
    expect(logged.filter((line) => line.includes('redireciona'))).toHaveLength(1);
    expect(logged.join()).not.toContain('falharam');
  });

  it('tries again when the other address fails', async () => {
    let failures = 1;
    answer = (res, hit) => {
      if (hit.path === '/moved') return res.writeHead(503).end();
      if (failures-- > 0) return res.writeHead(302, { location: `${url}/moved` }).end();
      res.end();
    };
    await controller().emit(event(1));
    expect(hits.map(({ path, body }) => [path, body?.data?.n])).toEqual([['/', 1], ['/moved', undefined], ['/', 1]]);
  });

  it.each([307, 308])('with %i takes the event to the other address', async (status) => {
    answer = redirect(status);
    await controller().emit(event(1));
    expect(hits.map(({ path, body }) => [path, body.data.n])).toEqual([['/', 1], ['/moved', 1]]);
  });
});
