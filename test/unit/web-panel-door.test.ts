import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  eventually,
  FakeYapYeti,
  ORIGIN,
  Panel,
  PASSWORD,
  Person,
  startPanel,
  startYapYeti,
} from '../fixtures/web-panel';

const file = join(process.cwd(), 'tools/web-panel/users.mjs');
let [Door, parseUsers, Sessions]: any[] = [];
beforeAll(async () => ({ Door, parseUsers, Sessions } = await import(file)));
/** With the least cost that it takes: where many passwords are tried one by one, what is looked at is the brake. */
const doorOfAna = () => {
  const [cost, salt] = [16_384, randomBytes(16)];
  const key = scryptSync(PASSWORD, salt, 32, { N: cost, r: 8, p: 1 });
  return new Door(parseUsers(`ana:scrypt:${cost}:${salt.toString('base64url')}:${key.toString('base64url')}`));
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The memory that docker-compose.yaml gives it. */
const CONTAINER_MB = Number(/mem_limit: (\d+)m/.exec(readFileSync('tools/web-panel/docker-compose.yaml', 'utf8'))?.[1]);

let api: FakeYapYeti;
let panel: Panel;
const people: Person[] = [];
const wires: net.Socket[] = [];

const start = async (env = {}) => (panel = await startPanel({ YAPYETI_URL: api.url, ...env }));
const enter = async (user = 'ana') => {
  const person = await new Person(panel).signIn(user);
  people.push(person);
  return person;
};
const login = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${panel.url}/api/login`, {
    method: 'POST',
    headers: { origin: ORIGIN, ...headers },
    body: JSON.stringify(body),
  });
const connect = async () => {
  const wire = net.connect(Number(new URL(panel.url).port), '127.0.0.1');
  wire.on('error', () => undefined);
  wires.push(wire);
  await new Promise((resolve) => wire.once('connect', resolve).once('close', resolve));
  return wire;
};

beforeEach(async () => {
  api = await startYapYeti();
});
afterEach(async () => {
  wires.splice(0).forEach((wire) => wire.destroy());
  people.splice(0).forEach((person) => person.leave());
  await panel?.stop();
  api.stop();
});

describe('the door of the web panel', () => {
  it('makes the line of a user, without the password and without what Docker Compose would replace', () => {
    const make = (input: string) =>
      execFileSync(process.execPath, ['tools/web-panel/user.mjs', 'ana'], { input, encoding: 'utf8', stdio: 'pipe' });
    const line = make(`${PASSWORD}\n`);
    expect(line).toMatch(/^ana:scrypt:32768:[\w-]{22}:[\w-]{43}\n$/);
    expect(line).not.toContain(PASSWORD);
    expect(() => make('short\n')).toThrow(/from 12 to 200/);
  });

  it('only lets in with the password, and gives a cookie that no script can read', async () => {
    await start();
    for (const body of [
      { user: 'ana', password: 'another-password' },
      { user: 'nobody', password: PASSWORD },
      { user: 'ana' },
      { user: ['ana'], password: [PASSWORD] },
      { user: '__proto__', password: PASSWORD },
    ]) {
      const refused = await login(body);
      expect([refused.status, refused.headers.get('set-cookie')]).toEqual([401, null]);
      expect(await refused.json()).toEqual({ error: 'wrongPassword' });
    }
    const given = (await login({ user: 'ana', password: PASSWORD })).headers.get('set-cookie');
    for (const part of ['__Host-panel=', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/'])
      expect(given).toContain(part);
  });

  it('stops whoever guesses, also many at once, and not the others', async () => {
    await start({ TRUST_PROXY: 'true' });
    const from = (address: string) => ({ 'x-forwarded-for': `10.0.0.1, ${address}` });
    const guess = () => login({ user: 'ana', password: 'another-password' }, from('198.51.100.7'));
    const statuses: number[] = [];
    // The ones that do not fit at once answer 503 without a check, and do not count.
    while (statuses.length < 200 && !statuses.includes(429))
      statuses.push(...(await Promise.all(Array.from({ length: 6 }, guess))).map(({ status }) => status));
    expect(statuses.filter((status) => status === 401)).toHaveLength(10);

    const right = { user: 'ana', password: PASSWORD };
    const stopped = await login(right, from('198.51.100.7'));
    const { error, retryAfter } = await stopped.json();
    expect([stopped.status, error]).toEqual([429, 'tooManyTries']);
    expect(retryAfter).toBeGreaterThan(800);
    expect(stopped.headers.get('retry-after')).toBe(String(retryAfter));
    expect((await login(right, from('198.51.100.8'))).status).toBe(200);
  });

  it('the wrong passwords of others do not keep out who came in from there before', async () => {
    const door = doorOfAna();
    const enterFrom = (address: string, password = PASSWORD) => door.enter('ana', password, address);
    expect(await enterFrom('198.51.100.7')).toEqual({ user: 'ana' });
    for (let i = 0; i < 50; i++) expect((await enterFrom(`203.0.113.${i}`, 'another-password')).status).toBe(401);
    expect((await enterFrom('198.51.100.8')).status).toBe(429);
    expect(await enterFrom('198.51.100.7')).toEqual({ user: 'ana' });
    // They have the brake of their address, as everybody.
    for (let i = 0; i < 10; i++) expect((await enterFrom('198.51.100.7', 'another-password')).status).toBe(401);
    expect((await enterFrom('198.51.100.7')).status).toBe(429);
  }, 30_000);

  it('stops whoever guesses from many networks of the same IPv6', async () => {
    const door = doorOfAna();
    const statuses: number[] = [];
    for (let i = 0; i < 41; i++)
      statuses.push((await door.enter(`name${i}`, 'another-password', `2001:db8:1:${i}`)).status);
    expect(statuses.lastIndexOf(401)).toBe(39);
    expect(statuses[40]).toBe(429);
    expect((await door.enter('ana', PASSWORD, '2001:db8:2:1')).user).toBe('ana');
  }, 30_000);

  it('without a proxy, does not believe the address that the request says', async () => {
    await start();
    const guess = (i: number) =>
      login({ user: 'ana', password: 'another-password' }, { 'x-forwarded-for': `198.51.100.${i}` });
    for (let i = 0; i < 10; i++) expect((await guess(i)).status).toBe(401);
    expect((await guess(11)).status).toBe(429);
  });

  it('behind a proxy, counts the address that the proxy says, with a port or without, and not what comes before', async () => {
    await start({ TRUST_PROXY: 'true' });
    const ways = [
      (i: number) => `198.51.100.${i}, 203.0.113.1`,
      (i: number) => `203.0.113.2:${2_000 + i}`,
      (i: number) => `[2001:db8:1:2::${i}]:${2_000 + i}`,
    ];
    for (const way of ways) {
      const guess = async (i: number) =>
        (await login({ user: `n${way(0)}${i}`, password: 'another-password' }, { 'x-forwarded-for': way(i) })).status;
      for (let i = 0; i < 10; i++) expect(await guess(i)).toBe(401);
      expect(await guess(11)).toBe(429);
    }
  }, 30_000);

  it('whoever has no password cannot fill the log', async () => {
    await start();
    for (let i = 0; i < 300; i++) await login({ user: 'x', password: 'x' });
    expect(panel.logs.filter((line) => line.includes('login refused')).length).toBeLessThan(150);
  }, 30_000);

  it('a session ends at its time, and tells its pages', async () => {
    await start({ SESSION_HOURS: '0.001' });
    const ana = await (await enter()).open();
    await ana.event('signedOut');
    expect(await ana.get('chats')).toEqual({ status: 401, error: 'signedOut' });
  });

  it('a call that is on keeps its session one more hour, and not without end', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const sessions = new Sessions(60_000, 10);
      const token = sessions.open('ana');
      const call = { call: true, signOut: vi.fn() };
      sessions.find(token).pages.add(call);
      vi.advanceTimersByTime(60_000 + 3_599_000);
      sessions.sweep();
      expect(sessions.find(token)).toBeDefined();
      expect(call.signOut).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1_000);
      sessions.sweep();
      expect(sessions.find(token)).toBeUndefined();
      expect(call.signOut).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('whoever signs in ends the session that the browser had, and its other tabs come back with the new one', async () => {
    await start();
    const [ana, elsewhere] = [await (await enter()).open(), await (await enter()).open()];
    const cookie = { cookie: ana.cookie };
    expect((await login({ user: 'leo', password: 'another-password' }, cookie)).status).toBe(401);
    expect(await ana.get('session')).toMatchObject({ user: 'ana' });

    expect((await login({ user: 'leo', password: PASSWORD }, cookie)).status).toBe(200);
    expect(await ana.get('chats')).toEqual({ status: 401, error: 'signedOut' });
    await eventually(() => expect(ana.isOver).toBe(true));
    // They would show the way in, with somebody already in.
    expect(ana.of('signedOut')).toEqual([]);
    expect((await elsewhere.get('chats')).status).toBe(200);
    expect(elsewhere.isOver).toBe(false);
  });

  it('gives every file that its page asks for, and nothing else of its folder', async () => {
    await start();
    const folder = 'tools/web-panel/page';
    const sources = readdirSync(folder).map((name) => readFileSync(join(folder, name), 'utf8'));
    const asked = sources.flatMap((text) =>
      [...text.matchAll(/["'(]\.?\/([\w-]+\.(?:js|css|svg|webp|woff2))["')]/g)].map(([, name]) => name),
    );
    expect([...new Set(asked), 'index.html'].sort()).toEqual(readdirSync(folder).sort());
    const kept: string[] = [];
    for (const name of new Set(asked)) {
      const { status, headers } = await fetch(`${panel.url}/${name}`);
      expect(status, name).toBe(200);
      const cache = headers.get('cache-control');
      expect(['no-store', 'private, max-age=3600']).toContain(cache);
      if (cache !== 'no-store') kept.push(name);
    }
    // The code and the styles of two versions do not work together, so they are asked for each time.
    expect(kept.sort()).toEqual(readdirSync(folder).filter((name) => /\.(svg|webp|woff2)$/.test(name)));
    for (const path of ['/panel.mjs', '/page/panel.js', '/../users.mjs', '/%2e%2e/users.mjs', '/.env', '/constructor'])
      expect((await fetch(panel.url + path)).status, path).toBe(404);
  });
});

describe('the web panel against who wants to end it, without a password', () => {
  const LOGIN = `POST /api/login HTTP/1.1\r\nHost: a\r\nOrigin: ${ORIGIN}\r\n`;
  it.each([
    ['many requests at once', '', 'GET /api/session HTTP/1.1\r\nHost: a\r\n\r\n'],
    ['many without Host', '', 'GET / HTTP/1.1\r\n\r\n'],
    ['many with an Expect', '', 'GET / HTTP/1.1\r\nHost: a\r\nExpect: x\r\n\r\n'],
    ['a body byte by byte', `${LOGIN}Transfer-Encoding: chunked\r\n\r\n`, '1\r\nx\r\n'],
    ['a body that never ends', `${LOGIN}Content-Length: 4096\r\n\r\n`, 'x'.repeat(4_095)],
  ])(
    'goes on with %s, from who does not read the answers',
    async (_how, head, request) => {
      await start();
      const ana = await (await enter()).open();
      const isWorking = async (text: string) => {
        api.add({ conversation: text });
        await ana.event('message', ({ message }) => message.text === text);
      };
      const isOne = head.includes('Content-Length');
      const many = Buffer.from(request.repeat(isOne ? 1 : Math.ceil(65_536 / request.length)));
      let most = 0;
      let isOver = false;
      const attacking = async () => {
        while (!isOver) {
          const missing = 400 - wires.filter((wire) => !wire.destroyed).length;
          // All of them write at the same moment.
          const fresh = await Promise.all(Array.from({ length: missing }, connect));
          for (const wire of fresh) {
            wire.pause();
            wire.write(Buffer.concat([Buffer.from(head), many]));
          }
          for (const wire of wires) if (!isOne && !wire.destroyed && wire.writableLength < 1_000_000) wire.write(many);
          await sleep(50);
          const { pid } = panel.child;
          most = Math.max(most, Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString()) / 1_024);
        }
      };
      const attack = attacking();
      await sleep(5_000);
      await isWorking('during the attack').finally(() => (isOver = true));
      await attack;
      await isWorking('after the attack');
      expect(most).toBeLessThan(CONTAINER_MB);
    },
    40_000,
  );

  const talk = async () => {
    const wire = await connect();
    const got = { text: '', isOver: false, write: (text: string) => wire.write(text) };
    wire.on('data', (data) => (got.text += data));
    wire.on('close', () => (got.isOver = true));
    return got;
  };
  const answers = (text: string) => text.split('HTTP/1.1 ').length - 1;

  it('answers one request at a time in each connection, and cuts it if the next one comes before', async () => {
    await start();
    const request = 'GET /health HTTP/1.1\r\nHost: a\r\n\r\n';
    const [polite, all] = [await talk(), await talk()];
    for (let i = 1; i <= 3; i++) {
      polite.write(request);
      await eventually(() => expect(answers(polite.text)).toBe(i));
    }
    expect(polite.isOver).toBe(false);
    all.write(request.repeat(50));
    await eventually(() => expect(all.isOver).toBe(true));
    expect(answers(all.text)).toBeLessThan(3);
  });

  it.each([
    ['without Host', 'GET /health HTTP/1.1\r\n\r\n', 0],
    ['with an Expect', 'GET /health HTTP/1.1\r\nHost: a\r\nExpect: x\r\n\r\n', 0],
    ['that waits for a 100', 'GET /health HTTP/1.1\r\nHost: a\r\nExpect: 100-continue\r\n\r\n', 0],
    ['with a body in pieces', `${LOGIN}Transfer-Encoding: chunked\r\n\r\n1\r\n{\r\n`, 0],
    ['that is not HTTP', 'nothing\r\n\r\n', 1],
    ['with endless headers', `GET /health HTTP/1.1\r\nHost: a\r\nX: ${'x'.repeat(20_000)}\r\n\r\n`, 1],
    ['to be a proxy', 'CONNECT a:1 HTTP/1.1\r\nHost: a\r\n\r\n', 0],
    ['for another protocol', 'GET / HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: h2c\r\n\r\n', 1],
  ])('cuts the connection of a request %s, with one answer at most', async (_what, wrong, most) => {
    await start();
    const wire = await talk();
    wire.write(wrong.repeat(20));
    await eventually(() => expect(wire.isOver).toBe(true));
    // To cut it with something unread is a reset, which can take away the answer before it is read here.
    expect(answers(wire.text)).toBeLessThanOrEqual(most);
  });

  it('lets others in while a person signs in without end', async () => {
    await start();
    let isOver = false;
    const signingIn = async () => {
      while (!isOver) await login({ user: 'ana', password: PASSWORD }).catch(() => undefined);
    };
    const attack = Promise.all(Array.from({ length: 30 }, signingIn));
    await sleep(500);
    // At the first try, every time.
    const others: number[] = [];
    for (let i = 0; i < 5; i++) others.push((await login({ user: 'leo', password: PASSWORD })).status);
    isOver = true;
    await attack;
    expect(others).toEqual([200, 200, 200, 200, 200]);
  }, 30_000);
});
