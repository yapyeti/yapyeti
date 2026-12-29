import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  KEY,
  NUMBER,
  ORIGIN,
  Page,
  PASSWORD,
  Phone,
  post,
  signIn,
  startPhone,
  startYapYeti,
  TOKEN,
} from '../fixtures/browser-phone';

const file = join(process.cwd(), 'tools/voip-browser-phone/users.mjs');
let [Door, parseUsers, userLine]: any[] = [];
beforeAll(async () => ({ Door, parseUsers, userLine } = await import(file)));
const eventually = <T>(test: () => T, timeout = 5_000) => vi.waitFor(test, { timeout, interval: 10 });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no failure',
    (error: Error) => error.message,
  );

let api: Awaited<ReturnType<typeof startYapYeti>>;
let phone: Phone;
let cookie: string;
const pages: Page[] = [];

async function start(env = {}) {
  phone = await startPhone({ YAPYETI_URL: api.url, ...env });
  api.phone = phone;
}
async function openPage(own = cookie) {
  const page = new Page(phone, own);
  pages.push(page);
  await page.opened;
  await eventually(() => expect(page.last('line')).toEqual({ type: 'line', state: 'ready' }));
  return page;
}
beforeEach(async () => {
  api = await startYapYeti();
});
afterEach(async () => {
  pages.splice(0).forEach(({ socket }) => socket.terminate());
  await phone?.stop();
  api.stop();
});

describe('the door of the browser phone', () => {
  it('does not start without users, and does not show what was written there', async () => {
    expect(await failure(startPhone({ PHONE_USERS: '' }))).toContain('PHONE_USERS has nobody');
    const reason = await failure(startPhone({ PHONE_USERS: 'ana:my-own-password' }));
    expect(reason).toContain('User 1 of PHONE_USERS');
    expect(reason).not.toContain('my-own-password');
  });

  it('does not start where the browser gives no microphone and the password would travel as it is', async () => {
    expect(await failure(startPhone({ PHONE_URL: 'http://phone.example.test' }))).toContain('PHONE_URL must be https');
  });

  it('does not start with what would leave the brake or the key without protection', async () => {
    expect(await failure(startPhone({ TRUST_PROXY: '' }))).toContain('set TRUST_PROXY');
    for (const url of [
      'http://api.example.test',
      'http://203.0.113.5:8080',
      'http://10.example.test',
      'https://a:b@api.example.test',
      'ftp://api',
    ])
      expect(await failure(startPhone({ YAPYETI_URL: url })), url).toContain('YAPYETI_URL must be https');
    for (const url of [
      'http://yapyeti_api:8080',
      'http://192.168.1.5:8080',
      'http://[::1]:8080',
      'https://api.example.test',
    ]) {
      phone = await startPhone({ YAPYETI_URL: url });
      await phone.stop();
    }
  });

  it('makes the line of a user, without the password and without what Docker Compose would replace', () => {
    const make = (input: string) =>
      execFileSync(process.execPath, ['tools/voip-browser-phone/user.mjs', 'ana'], {
        input,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    const line = make(`${PASSWORD}\n`);
    expect(line).toMatch(/^ana:scrypt:32768:[\w-]{22}:[\w-]{43}\n$/);
    expect(line).not.toContain(PASSWORD);
    expect(() => make('short\n')).toThrow(/from 12 to 200/);
  });

  it('only lets in with the password, and the page never gets the key of the instance', async () => {
    await start();
    for (const body of [
      { user: 'ana', password: 'another-password' },
      { user: 'nobody', password: PASSWORD },
      { user: 'ana' },
      { user: ['ana'], password: [PASSWORD] },
      { user: '__proto__', password: PASSWORD },
    ]) {
      const refused = await post(phone, '/login', body);
      expect([refused.status, refused.headers.get('set-cookie')]).toEqual([401, null]);
    }
    const response = await post(phone, '/login', { user: 'ana', password: PASSWORD });
    expect(response.status).toBe(200);
    const given = response.headers.get('set-cookie');
    for (const part of ['__Host-phone=', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/'])
      expect(given).toContain(part);

    cookie = given.split(';')[0];
    const page = await openPage();
    const scripts = ['phone', 'sound', 'texts', 'worklet', 'keypad', 'keypad-texts', 'scene'].map(
      (name) => `/${name}.js`,
    );
    const files = ['/', ...scripts, '/phone.css', '/scene.css', '/session'];
    const said = await Promise.all(
      files.map(async (path) => (await fetch(phone.url + path, { headers: { cookie } })).text()),
    );
    const all = JSON.stringify([...said, ...page.messages, ...phone.logs]);
    for (const secret of [KEY, TOKEN, PASSWORD]) expect(all).not.toContain(secret);
    expect(api.requests.every(({ key }) => key === KEY)).toBe(true);
  });

  it('refuses a page without a session, or of another site', async () => {
    await start();
    cookie = await signIn(phone);
    const enter = (own: string, origin?: string) => failure(new Page(phone, own, origin).opened);
    expect(await enter('')).toBe('401');
    expect(await enter('__Host-phone=invented')).toBe('401');
    expect(await enter(cookie, 'https://another.example.test')).toBe('403');
    expect(await enter(cookie, '')).toBe('403');
    const login = { user: 'ana', password: PASSWORD };
    expect((await post(phone, '/login', login, { origin: 'https://another.example.test' })).status).toBe(403);
    expect((await post(phone, '/logout', {}, { origin: 'null', cookie })).status).toBe(403);
    expect(api.requests).toEqual([]);
    await openPage();
  });

  it('stops whoever guesses, also many at once, and not the others', async () => {
    await start({ TRUST_PROXY: 'true' });
    const guess = (address: string) =>
      post(
        phone,
        '/login',
        { user: 'ana', password: 'another-password' },
        { 'x-forwarded-for': `10.0.0.1, ${address}` },
      );
    const statuses: number[] = [];
    // More than the checks that fit at once: those answer 503 without a check, and do not count.
    while (statuses.length < 200 && !statuses.includes(429))
      statuses.push(
        ...(await Promise.all(Array.from({ length: 6 }, () => guess('198.51.100.7')))).map(({ status }) => status),
      );
    expect(statuses.filter((status) => status === 401)).toHaveLength(10);
    const login = { user: 'ana', password: PASSWORD };
    const stopped = await post(phone, '/login', login, { 'x-forwarded-for': '198.51.100.7' });
    expect(stopped.status).toBe(429);
    expect(Number(stopped.headers.get('retry-after'))).toBeGreaterThan(800);
    expect(await signIn(phone, 'ana', { 'x-forwarded-for': '198.51.100.8' })).toContain('__Host-phone=');
  });

  it('the wrong passwords of others do not keep out who came in from there before', async () => {
    const users = parseUsers(await userLine('ana', PASSWORD));
    const door = new Door(users);
    const enter = (address: string, password = PASSWORD) => door.enter('ana', password, address);
    expect(await enter('198.51.100.7')).toEqual({ user: 'ana' });
    for (let i = 0; i < 50; i++) expect((await enter(`203.0.113.${i}`, 'another-password')).status).toBe(401);
    expect((await enter('198.51.100.8')).status).toBe(429);
    expect(await enter('198.51.100.7')).toEqual({ user: 'ana' });
    // They have the brake of their address, as everybody.
    for (let i = 0; i < 10; i++) expect((await enter('198.51.100.7', 'another-password')).status).toBe(401);
    expect((await enter('198.51.100.7')).status).toBe(429);
  }, 30_000);

  it('stops whoever guesses from many networks of the same IPv6', async () => {
    const door = new Door(parseUsers(await userLine('ana', PASSWORD)));
    const statuses: number[] = [];
    expect((await door.enter('ana', PASSWORD, '2001:db8:1:ffff')).user).toBe('ana');
    for (let i = 0; i < 41; i++)
      statuses.push((await door.enter(`name${i}`, 'another-password', `2001:db8:1:${i}`)).status);
    expect(statuses.lastIndexOf(401)).toBe(39);
    expect(statuses[40]).toBe(429);
    expect((await door.enter('ana', PASSWORD, '2001:db8:1:fffe')).status).toBe(429);
    for (const other of ['2001:db8:2:1', '2001:db8:1:ffff'])
      expect((await door.enter('ana', PASSWORD, other)).user).toBe('ana');
  }, 30_000);

  it('without a proxy, does not believe the address that the request says', async () => {
    await start();
    const guess = (i: number) =>
      post(phone, '/login', { user: 'ana', password: 'another-password' }, { 'x-forwarded-for': `198.51.100.${i}` });
    for (let i = 0; i < 10; i++) expect((await guess(i)).status).toBe(401);
    expect((await guess(11)).status).toBe(429);
  });

  it('behind a proxy, counts the address that the proxy says, with a port or without, and not what comes before', async () => {
    await start({ TRUST_PROXY: 'true' });
    const guess = async (i: number, address: string) =>
      (
        await post(
          phone,
          '/login',
          { user: `n${address}${i}`, password: 'another-password' },
          { 'x-forwarded-for': address },
        )
      ).status;
    const ways = [
      (i: number) => `198.51.100.${i}, 203.0.113.1`,
      (i: number) => `203.0.113.2:${2_000 + i}`,
      (i: number) => `[2001:db8:1:2::${i}]:${2_000 + i}`,
    ];
    for (const way of ways) {
      for (let i = 0; i < 10; i++) expect(await guess(i, way(i))).toBe(401);
      expect(await guess(11, way(11))).toBe(429);
    }
  }, 30_000);

  it('whoever has no password cannot fill the log', async () => {
    await start();
    for (let i = 0; i < 300; i++) await post(phone, '/login', { user: 'x', password: 'x' });
    expect(phone.logs.filter((line) => line.includes('login refused')).length).toBeLessThan(150);
  }, 30_000);

  it('a session ends: at its time, or when signing out, which also hangs up', async () => {
    await start({ SESSION_HOURS: '0.001' });
    cookie = await signIn(phone);
    const page = await openPage();
    await eventually(() => expect(page.closed).toBe(4401));
    expect(await failure(new Page(phone, cookie).opened)).toBe('401');
    await phone.stop();

    await start();
    cookie = await signIn(phone);
    const other = await openPage();
    other.ask({ type: 'dial', number: NUMBER });
    await eventually(() => expect(api.legs).toHaveLength(1));
    await post(phone, '/logout', {}, { cookie });
    await eventually(() => expect(api.legs[0].asked).toEqual(['clear', 'hangup']));
    await eventually(() => expect(other.closed).toBe(4401));
    expect(await failure(new Page(phone, cookie).opened)).toBe('401');
  });

  it('serves the page with a strict policy, and nothing else of its folder', async () => {
    await start();
    const page = await fetch(phone.url);
    const policy = page.headers.get('content-security-policy');
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`connect-src 'self' ${ORIGIN.replace('https', 'wss')}`);
    expect(page.headers.get('strict-transport-security')).toMatch(/^max-age=\d+$/);
    expect(policy).toContain("font-src 'self'");
    expect(policy).not.toMatch(/unsafe|\*|data:|blob:/);
    for (const path of ['/phone.mjs', '/page/phone.js', '/../users.mjs', '/%2e%2e/users.mjs', '/.env', '/constructor'])
      expect((await fetch(phone.url + path)).status, path).toBe(404);
  });

  it('has the logo in place of its name, which is there once for who does not see it', () => {
    const page = readFileSync('tools/voip-browser-phone/page/index.html', 'utf8');
    const [title] = /<h1>.*?<\/h1>/s.exec(page);
    const images = [...title.matchAll(/<img class="on-(\w+)" src="\/logo-(\w+)\.svg" alt=""/g)];
    expect(images.map(([, behind, file]) => [behind, file])).toEqual([
      ['light', 'light'],
      ['dark', 'dark'],
    ]);
    expect(page.match(/data-text="title"/g)).toHaveLength(1);
    expect(title).toContain('<span class="unseen" data-text="title"></span>');
  });

  it('gives every file that the page asks for, and the browser only keeps the font and the pictures', async () => {
    await start();
    const folder = 'tools/voip-browser-phone/page';
    const sources = readdirSync(folder)
      .filter((name) => /\.(html|css|js)$/.test(name))
      .map((name) => readFileSync(join(folder, name), 'utf8'));
    const paths = sources.flatMap((text) =>
      [...text.matchAll(/["'(]\.?\/([\w-]+\.(?:js|css|svg|webp|woff2))["')]/g)].map(([, name]) => name),
    );
    // Its license goes in the image and in the repository, next to the font. Nothing else is left without use.
    const inFolder = readdirSync(folder).filter((name) => !['index.html', 'OFL-Saira.txt'].includes(name));
    expect([...new Set(paths)].sort()).toEqual(inFolder.sort());
    const types = {
      js: 'text/javascript',
      css: 'text/css',
      svg: 'image/svg+xml',
      webp: 'image/webp',
      woff2: 'font/woff2',
    };
    for (const name of inFolder) {
      const response = await fetch(`${phone.url}/${name}`);
      const type = name.split('.').at(-1);
      expect([name, response.status, response.headers.get('content-type').split(';')[0]]).toEqual([
        name,
        200,
        types[type],
      ]);
      const isKept = ['webp', 'woff2'].includes(type);
      expect(response.headers.get('cache-control'), name).toBe(isKept ? 'public, max-age=604800' : 'no-store');
      expect(Buffer.from(await response.arrayBuffer()).equals(readFileSync(join(folder, name))), name).toBe(true);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    }
    for (const path of ['/', '/session'])
      expect((await fetch(phone.url + path)).headers.get('cache-control'), path).toBe('no-store');
  });
});
