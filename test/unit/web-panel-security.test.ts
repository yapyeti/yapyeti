import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ANA,
  ANA_HIDDEN,
  eventually,
  FakeYapYeti,
  GLOBAL_KEY,
  KEY,
  ORIGIN,
  Panel,
  PASSWORD,
  Person,
  SECRETS,
  startPanel,
  startYapYeti,
  usersOf,
} from '../fixtures/web-panel';

const ROUTE = /route\(\s*'(\w+)',\s*['`](\/api\/[^'`]+)['`]/g;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no failure',
    (error: Error) => error.message,
  );
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(200, 7)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from('ftypM4A '), Buffer.alloc(200, 7)]);

let api: FakeYapYeti;
let panel: Panel;
let ana: Person;
let leo: Person;
const people: Person[] = [];

async function enter(user: string, on = panel) {
  const person = await new Person(on).signIn(user);
  people.push(person);
  return person;
}
async function start(env = {}) {
  panel = await startPanel({ YAPYETI_URL: api.url, ...env });
  ana = await enter('ana');
  leo = await enter('leo');
}

beforeEach(async () => {
  api = await startYapYeti();
});
afterEach(async () => {
  people.splice(0).forEach((person) => person.leave());
  await panel?.stop();
  api.stop();
});

describe('the keys and the web panel', () => {
  /** Uses everything as both people, and gives back all that they were told. */
  async function useEverything() {
    api.link = { base64: 'data:image/png;base64,iVBORw0KGgo=', pairingCode: null };
    const kinds: Record<string, any> = {
      conversation: 'hello',
      imageMessage: { mimetype: 'image/jpeg', caption: 'a photo', fileLength: JPEG.length },
      audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 3, fileLength: OGG.length },
      videoMessage: { mimetype: 'video/mp4', seconds: 3, fileLength: 10 },
      stickerMessage: { mimetype: 'image/webp', fileLength: 10 },
      documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf', fileLength: 10 },
      locationMessage: { degreesLatitude: 1, degreesLongitude: 2, name: 'Here' },
      contactMessage: { displayName: 'Bea', vcard: 'BEGIN:VCARD\nTEL;waid=15550100002:+1 555 010 0002\nEND:VCARD' },
      reactionMessage: { text: '👍', key: { id: 'REF' } },
      pollCreationMessage: { name: 'a poll' },
    };
    for (const [kind, content] of Object.entries(kinds)) {
      const quote = {
        stanzaId: 'REF',
        quotedMessage: { imageMessage: { caption: 'quoted', mediaKey: SECRETS.media } },
      };
      const message = api.add({ [kind]: content }, { context: quote });
      api.files[message.key.id] = kind === 'audioMessage' ? OGG : JPEG;
    }
    await Promise.all([ana.open(), leo.open()]);
    for (const person of [ana, leo]) {
      await person.get('session');
      await person.get('about');
      const chat = await person.chat();
      const { messages } = await person.get(`chats/${chat}/messages`);
      expect(messages).toHaveLength(Object.keys(kinds).length + (person === leo ? 1 : 0));
      for (const { id, file } of messages) {
        const res = await person.ask(`chats/${chat}/files/${id}${file ? '?as=download' : ''}`);
        person.said += JSON.stringify([...res.headers]) + (await res.text());
      }
      await person.get(`chats/${chat}/read`, { method: 'POST' });
      const id = `send-of-${person === ana ? 'ana' : 'leo'}`.padEnd(20, '0');
      await person.get(`chats/${chat}/messages`, { body: { id, text: 'an answer' } });
      await person.event('send', (send) => send.id === id && send.state === 'sent');
      await person.event('message', ({ message }) => message.isMine);
      await person.get('sends');
      await person.get(`sends/${id}`, { method: 'DELETE' });
      const label = await person.get('labels', { body: { name: `of ${id}` } });
      await person.get(`chats/${chat}/labels/${label.id}`, { method: 'POST' });
      // Whoever writes down what they were told can write down the key.
      const note = await person.get(`chats/${chat}/notes`, { body: { id, text: `a note with ${KEY}` } });
      await person.get(`chats/${chat}/notes/${id}`, { body: { text: `another one with ${KEY}`, version: 9 } });
      await person.get(`chats/${chat}/notes/${id}`, { body: { text: 'changed', version: note.version } });
      await person.get(`labels/${label.id}`, { body: { name: `now of ${id}`, version: 1 } });
      await person.get(`chats/${chat}/card`);
      await person.get('search', { body: { label: label.id, query: 'ana' } });
      await person.get(`chats/${chat}/notes/${id}?version=2`, { method: 'DELETE' });
      await person.get(`chats/${chat}/labels/${label.id}`, { method: 'DELETE' });
      await person.get(`labels/${label.id}?version=2`, { method: 'DELETE' });
      await person.get('labels');
      await person.get(`chats/${chat}/card`, { method: 'DELETE' });
      await person.get('nothing');
    }
    api.connection = 'close';
    api.closed = { disconnectionReasonCode: 401, disconnectionObject: JSON.stringify({ token: SECRETS.token }) };
    await ana.event('status', ({ closed }) => closed?.reason === 'loggedOut');
    expect(await ana.get('connection/connect', { body: {} })).toMatchObject({ state: 'qr' });
    await ana.get('connection/restart', { body: {} });
    await leo.get('connection/connect', { body: {} });
    for (const route of Object.keys({ findChats: 1, findMessages: 1, connect: 1, fetchInstances: 1 }))
      api.answers[route] = () => ({ status: 500, body: { message: [`it failed with ${KEY} and ${SECRETS.token}`] } });
    await ana.get('chats?after=1.aaaaaaaaaaaaaaaaaaaaaa');
    await ana.get(`connection/connect`, { body: {} });
    const pages = await Promise.all(
      ['', 'panel.js', 'links.js', 'panel.css', 'health'].map((path) => fetch(`${panel.url}/${path}`)),
    );
    return [ana.said, leo.said, ...(await Promise.all(pages.map((page) => page.text()))), ...panel.logs].join('\n');
  }

  it('no answer of any route, event, page or log has a secret that YapYeti keeps beside the messages', async () => {
    await start();
    const said = await useEverything();
    expect(said).toContain('a photo');
    expect(said).toContain('an answer');
    expect(said).toContain('a note with ***');
    expect(said).toContain('event: forgotten');
    for (const [name, secret] of Object.entries({ ...SECRETS, KEY, PASSWORD }))
      expect(said.includes(secret), name).toBe(false);
    // Every request went with the key, which is why it matters.
    expect(api.requests.every(({ key }) => key === KEY)).toBe(true);
  });

  it('the browser keeps nothing that has data, and a photo of a chat least of all', async () => {
    const { id, key } = api.add({ imageMessage: { mimetype: 'image/jpeg', fileLength: JPEG.length } });
    api.files[key.id] = JPEG;
    await start();
    const chat = await ana.chat();
    const photo = `chats/${chat}/files/${id}`;
    expect((await ana.ask(photo)).headers.get('content-type')).toBe('image/jpeg');
    const data = [
      'session',
      'about',
      'events',
      'chats',
      'sends',
      `chats/${chat}/messages`,
      photo,
      `${photo}?as=download`,
    ];
    for (const [path, expected] of [['../', 200], ...data.map((one) => [one, 200]), ['nothing', 404]] as const) {
      const { status, headers } = await ana.ask(String(path));
      expect([status, headers.get('cache-control')], String(path)).toEqual([expected, 'no-store']);
    }
    const entered = await ana.ask('login', { body: { user: 'ana', password: PASSWORD } });
    expect([entered.status, entered.headers.get('cache-control')]).toEqual([200, 'no-store']);
  });

  it('the key of the instance does not reach the page either when somebody writes it in a chat', async () => {
    await start();
    const forms = [KEY, encodeURIComponent(KEY)];
    for (const form of forms) api.add({ conversation: `my key is ${form}, keep it` }, { name: `Ana ${form}` });
    const file = api.add({ documentMessage: { fileName: `${KEY}.txt`, mimetype: 'text/plain', fileLength: 100 } });
    api.files[file.key.id] = Buffer.from(`INSTANCE_KEY=${KEY}`);
    await ana.open();
    const [{ id: chat }] = (await ana.get('chats')).chats;
    const { messages } = await ana.get(`chats/${chat}/messages`);
    expect(messages.map(({ text }: any) => text)).toContain('my key is ***, keep it');
    expect(await ana.get(`chats/${chat}/files/${file.id}?as=download`)).toMatchObject({
      status: 403,
      error: 'fileBlocked',
    });
    api.add({ conversation: `again: ${KEY}` });
    await ana.event('message', ({ message }) => message.text === 'again: ***');
    for (const form of forms) expect(ana.said).not.toContain(form);
  });

  it('nor in the name of a file, nor half of it where a text is cut', async () => {
    await start();
    await ana.open();
    const cutAt = (length: number) => `${'x'.repeat(length - 20)}${KEY}`;
    const quoted = { stanzaId: 'REF', quotedMessage: { conversation: cutAt(300) } };
    const file = api.add({ documentMessage: { fileName: KEY, mimetype: 'text/plain', fileLength: 100 } });
    api.files[file.key.id] = Buffer.from('nothing');
    api.add({ documentMessage: { fileName: cutAt(120) } });
    api.add({ conversation: cutAt(65_536) }, { name: cutAt(120) });
    api.add({ conversation: cutAt(200) }, { name: cutAt(120), context: quoted });
    await ana.event('chat', ({ last }) => last.text?.startsWith('xxx') && last.text.length < 300);
    const chat = await ana.chat(`${'x'.repeat(100)}***`);
    await ana.get(`chats/${chat}/messages`);
    const res = await ana.ask(`chats/${chat}/files/${file.id}?as=download`);
    expect(res.status).toBe(200);
    const all = ana.said + JSON.stringify([...res.headers]);
    expect(all).toContain('***');
    expect(all).not.toContain(KEY.slice(0, 8));
  });

  it('it does not start with the global key, nor goes on if YapYeti answers later', async () => {
    const reason = await failure(startPanel({ YAPYETI_URL: api.url, INSTANCE_KEY: GLOBAL_KEY }));
    expect(reason).toContain('It did not start (1)');
    expect(reason).toContain('INSTANCE_KEY is the global key');
    expect(reason).not.toContain(GLOBAL_KEY);
    // With that key nothing was asked of the instance.
    expect(api.requests).toEqual([]);

    api.answers.connectionState = () => undefined;
    const port = new URL(api.url).port;
    api.stop();
    await sleep(100);
    panel = await startPanel({ YAPYETI_URL: `http://127.0.0.1:${port}`, INSTANCE_KEY: GLOBAL_KEY });
    ana = await enter('ana');
    const late = await startYapYeti();
    const door = net.createServer((socket) => {
      const other = net.connect(Number(new URL(late.url).port), '127.0.0.1');
      for (const [one, two] of [
        [socket, other],
        [other, socket],
      ])
        one.pipe(two).on('error', () => undefined);
    });
    door.listen(Number(port), '127.0.0.1');
    await once(door, 'listening');
    await ana.get('chats').catch(() => undefined);
    await eventually(() => expect(panel.child.exitCode).toBe(1));
    expect(panel.logs.join('\n')).toContain('INSTANCE_KEY is the global key');
    expect(late.requests).toEqual([]);
    door.close();
    late.stop();
  });
});

describe('what others write to the web panel', () => {
  const STRANGE = [
    '<img src=x onerror=alert(1)><script>alert(1)</script>',
    '"><svg onload=alert(1)>',
    'javascript:alert(1) data:text/html,<b>x</b> https://bank.example@bad.example/ http://ok.example/a?b=1',
    '\u202egpj.exe \u2028 \u0000 </script> data: \n\nevent: signedOut\ndata: {}\n\n',
  ];

  it('comes as it was written, as JSON, and cannot make up an event', async () => {
    await start();
    await ana.open();
    for (const text of STRANGE) api.add({ conversation: text }, { name: `<b>${text.slice(0, 20)}</b>` });
    for (const text of STRANGE)
      expect((await ana.event('message', ({ message }) => message.text === text)).message.type).toBe('text');
    expect(ana.of('signedOut')).toEqual([]);
    const res = await ana.ask('chats');
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('is never a link, unless it is an address of the web without tricks', async () => {
    const { partsOf } = await import(`${process.cwd()}/tools/web-panel/page/links.js`);
    const hrefs = (text: string) => partsOf(text).flatMap(({ href }: any) => (href ? [href] : []));
    for (const text of STRANGE) {
      expect(
        partsOf(text)
          .map((part: any) => part.text)
          .join(''),
      ).toBe(text);
      expect(hrefs(text)).toEqual(text.includes('ok.example') ? ['http://ok.example/a?b=1'] : []);
    }
    expect(hrefs('see https://a.example/<script> or HTTPS://B.example"onclick=x')).toEqual([
      'https://a.example/',
      'https://b.example/',
    ]);
  });

  it('cannot run in the page: it has no permission to turn text into HTML, nor to load from others', async () => {
    await start();
    const policy = (await fetch(panel.url)).headers.get('content-security-policy');
    for (const rule of [
      "default-src 'none'",
      "script-src 'self'",
      "require-trusted-types-for 'script'",
      "trusted-types 'none'",
      "frame-ancestors 'none'",
      "connect-src 'self'",
    ])
      expect(policy).toContain(rule);
    expect(policy).not.toMatch(/unsafe|https?:|\*/);
  });
});

describe('the files of the web panel', () => {
  let chat: string;
  async function withFiles(files: [Record<string, any>, Buffer][]) {
    const messages = files.map(([content, bytes]) => {
      const message = api.add(content);
      api.files[message.key.id] = bytes;
      return message;
    });
    await start();
    chat = await ana.chat();
    return messages.map(({ id }) => `chats/${chat}/files/${id}`);
  }
  const photo = (more = {}) => ({ imageMessage: { mimetype: 'image/jpeg', fileLength: 500, ...more } });

  it('shows a photo and a voice note, and changes the format of the note if it is asked to', async () => {
    const [seen, heard] = await withFiles([
      [photo(), JPEG],
      [{ audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, fileLength: '204' } }, OGG],
    ]);
    const shown = await ana.ask(seen);
    expect([shown.status, shown.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect(Buffer.from(await shown.arrayBuffer())).toEqual(JPEG);
    expect((await ana.ask(heard)).headers.get('content-type')).toBe('audio/ogg');
    api.answers.getBase64FromMediaMessage = ({ convertToMp4 }) => ({
      status: 201,
      body: { base64: (convertToMp4 ? MP4 : OGG).toString('base64') },
    });
    expect((await ana.ask(`${heard}?as=mp4`)).headers.get('content-type')).toBe('audio/mp4');
    expect((await ana.ask(`${seen}?as=mp4`)).status).toBe(400);
  });

  it('gives a long voice note in the other format, where it takes many times more', async () => {
    const note = { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, fileLength: 100_000, seconds: 200 } };
    const [heard] = await withFiles([[note, Buffer.concat([MP4, Buffer.alloc(3_000_000)])]]);
    expect((await ana.ask(`${heard}?as=mp4`)).status).toBe(200);
  });

  it('does not show what says that it is a photo and is a page, and gives it only to save', async () => {
    const html = Buffer.from('<!doctype html><script>alert(document.domain)</script>');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    const paths = await withFiles([
      [photo({ mimetype: 'text/html' }), html],
      [photo({ mimetype: 'image/svg+xml' }), svg],
      [photo(), svg],
      [{ audioMessage: { mimetype: 'audio/ogg', fileLength: 500 } }, JPEG],
      [{ documentMessage: { mimetype: 'text/html', fileName: 'x.html', fileLength: 500 } }, html],
      [{ documentMessage: { mimetype: 'image/jpeg', fileName: 'x.jpg', fileLength: 500 } }, JPEG],
    ]);
    for (const path of paths) {
      expect(await ana.get(path), path).toMatchObject({ status: 415, error: 'notWhatItSays' });
      const saved = await ana.ask(`${path}?as=download`);
      expect(saved.status).toBe(200);
      expect(saved.headers.get('content-type')).toBe('application/octet-stream');
      expect(saved.headers.get('content-disposition')).toMatch(/^attachment; /);
      expect(saved.headers.get('x-content-type-options')).toBe('nosniff');
      expect(saved.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    }
  });

  it('gives a name to save that cannot break the header, leave the folder nor look like another one', async () => {
    const names = [
      'a"; filename="b.exe',
      '../../.bashrc',
      'x\r\nset-cookie: a=b',
      '\u202egpj.exe',
      'año 100% ñ.pdf',
      '\ud800',
    ];
    const paths = await withFiles(names.map((fileName) => [{ documentMessage: { fileName, fileLength: 500 } }, JPEG]));
    for (const path of paths) {
      const saved = await ana.ask(`${path}?as=download`);
      expect(saved.status, path).toBe(200);
      expect(saved.headers.get('set-cookie')).toBeNull();
      const value = saved.headers.get('content-disposition');
      expect(value).toMatch(/^attachment; filename="[^"\\/\r\n]*"; filename\*=UTF-8''[\w%.!#$&+^`|~-]*$/);
      expect(decodeURIComponent(value.split("''")[1])).not.toMatch(/[\u202a-\u202e/\\\r\n]|^\./);
    }
  });

  it('stops at 20 MB, whatever the message says that it has', async () => {
    const MB = 1_048_576;
    const [large, liar, gone] = await withFiles([
      [photo({ fileLength: { low: 21 * MB, high: 0 } }), JPEG],
      [photo({ fileLength: 1_000 }), Buffer.concat([JPEG, Buffer.alloc(3 * MB)])],
      [photo(), JPEG],
    ]);
    expect(await ana.get(large)).toMatchObject({ status: 413, error: 'tooLarge' });
    expect(api.asked('getBase64FromMediaMessage')).toHaveLength(0);
    expect(await ana.get(liar)).toMatchObject({ status: 413, error: 'tooLarge' });
    api.files = {};
    expect(await ana.get(gone)).toMatchObject({ status: 404, error: 'fileGone' });
  });

  it('are only the ones of that chat', async () => {
    const [path] = await withFiles([[photo(), JPEG]]);
    api.add(photo(), { from: '15550100009', name: 'Other', id: 'other-message' });
    api.files = Object.fromEntries(api.messages.map(({ key }) => [key.id, JPEG]));
    expect((await ana.ask(path)).status).toBe(200);
    expect(await ana.get(`chats/${chat}/files/other-message`)).toMatchObject({ status: 404, error: 'noMessage' });
    expect(await ana.get('chats/aaaaaaaaaaaaaaaaaaaaaa/messages')).toMatchObject({ status: 404, error: 'noChat' });
  });
});

describe('who can use the web panel', () => {
  // From the code, so that a new one is never without these checks.
  const ROUTES = [...readFileSync('tools/web-panel/panel.mjs', 'utf8').matchAll(ROUTE)]
    .map(([, method, path]) => [method, path.replace('/api/', '').replaceAll('${ID}', 'x')])
    .filter(([, path]) => !['session', 'login', 'logout'].includes(path));
  const isAsked = () => api.requests.length;

  it('nobody without a session, nor with one that is made up or over', async () => {
    await start();
    expect(ROUTES.length).toBeGreaterThan(20);
    const before = isAsked();
    const stranger = new Person(panel);
    for (const cookie of ['', '__Host-panel=invented', ana.cookie.replace('__Host-panel', 'panel')]) {
      stranger.cookie = cookie;
      for (const [method, path] of ROUTES)
        expect(await stranger.get(path, { method }), path).toMatchObject({ status: 401, error: 'signedOut' });
    }
    await ana.open();
    const asked = ana.cookie;
    expect((await ana.get('logout', { method: 'POST' })).status).toBe(200);
    await ana.event('signedOut');
    stranger.cookie = asked;
    expect((await stranger.get('chats')).status).toBe(401);
    expect(await stranger.get('session')).toEqual({ status: 200, user: null });
    expect(before).toBeLessThanOrEqual(1);
  });

  it('the team cannot see the QR nor touch the connection, and YapYeti is not even asked', async () => {
    api.connection = 'close';
    api.link = { base64: 'data:image/png;base64,iVBORw0KGgo=', pairingCode: 'ABCD1234' };
    await start();
    await leo.open();
    expect(await leo.get('session')).toMatchObject({ user: 'leo', role: 'team' });
    for (const body of [{}, { number: '15550100000' }])
      expect(await leo.get('connection/connect', { body })).toEqual({ status: 403, error: 'ownerOnly' });
    expect(await leo.get('connection/restart', { body: {} })).toEqual({ status: 403, error: 'ownerOnly' });
    for (const route of ['connect', 'restart', 'logout']) expect(api.asked(route)).toHaveLength(0);

    expect(await ana.get('connection/connect', { body: {} })).toMatchObject({ status: 200, state: 'qr' });
    await sleep(300);
    // Nor when an owner has it on the screen.
    expect(leo.said).not.toContain('iVBORw0KGgo');
  });

  it('another page cannot do anything with the session of who visits it', async () => {
    await start();
    const before = isAsked();
    for (const origin of [
      'https://bad.example.test',
      'null',
      `${ORIGIN}.bad.example`,
      ORIGIN.replace('https', 'http'),
      '',
    ]) {
      const headers = { origin };
      for (const [method, path] of [...ROUTES, ['POST', 'login'], ['POST', 'logout']].filter(([one]) => one !== 'GET'))
        expect(await ana.get(path, { method, headers }), `${path} ${origin}`).toMatchObject({
          status: 403,
          error: 'otherOrigin',
        });
    }
    for (const site of ['cross-site', 'same-site'])
      for (const [, path] of ROUTES.filter(([method]) => method === 'GET'))
        expect((await ana.ask(path, { headers: { 'sec-fetch-site': site } })).status, path).toBe(403);
    expect(isAsked()).toBe(before);
    const res = await ana.ask('session', { headers: { origin: 'https://bad.example.test' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect((await ana.get('session')).user).toBe('ana');
  });

  it('does not start without users or an owner, nor where the password would travel as it is', async () => {
    const reasons: [Record<string, string>, string][] = [
      [{ PANEL_USERS: '' }, 'PANEL_USERS has nobody'],
      [{ PANEL_OWNERS: '' }, 'PANEL_OWNERS is not set'],
      [{ PANEL_OWNERS: 'ana,eva' }, 'PANEL_OWNERS has a name that is not in PANEL_USERS'],
      [{ PANEL_URL: 'http://panel.example.test' }, 'PANEL_URL must be https'],
      [{ TRUST_PROXY: '' }, 'set TRUST_PROXY'],
      [{ INSTANCE_KEY: 'short' }, 'INSTANCE_KEY must have at least 16'],
      [{ YAPYETI_URL: 'http://api.example.test' }, 'YAPYETI_URL must be https'],
      [{ PHONE_PAGE_URL: 'javascript:alert(1)' }, 'PHONE_PAGE_URL must be'],
    ];
    const found = await Promise.all(reasons.map(([env]) => failure(startPanel({ YAPYETI_URL: api.url, ...env }))));
    found.forEach((reason, at) => expect(reason).toContain(reasons[at][1]));
  });
});

describe('a send of the web panel that nobody knows how it ended', () => {
  beforeEach(async () => {
    api.add({ conversation: 'hello' });
  });
  const id = 'doubtful-send-000001';

  it.each([
    ['the connection is cut', () => undefined],
    ['YapYeti fails', () => ({ status: 500, body: { message: ['Internal server error'] } })],
    ['the proxy gives up', () => ({ status: 504, body: {} })],
    ['WhatsApp fails halfway', () => ({ status: 400, body: { response: { message: ['Connection Closed'] } } })],
    ['the answer has no message', () => ({ status: 201, body: {} })],
  ])('is not repeated by itself when %s, and stays until somebody decides', async (_why, answer) => {
    await start();
    await ana.open();
    const chat = await ana.chat();
    api.answers.sendText = answer;
    await ana.get(`chats/${chat}/messages`, { body: { id, text: 'are you there?' } });
    const ended = await ana.event('send');
    expect(ended).toMatchObject({ id, state: 'unknown', text: 'are you there?' });
    expect(ended.error).toBeUndefined();

    // YapYeti is well again, the page comes back and asks for the same.
    api.answers = {};
    await ana.get(`chats/${chat}/messages`, { body: { id, text: 'are you there?' } });
    await sleep(700);
    expect(api.asked('sendText')).toHaveLength(1);
    expect((await leo.get(`chats/${chat}/messages`)).sends).toMatchObject([{ id, state: 'unknown', by: 'ana' }]);
    expect((await leo.get(`sends/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await ana.event('send', ({ state }) => state === 'discarded')).toMatchObject({ id });
    expect(api.asked('sendText')).toHaveLength(1);
  });
});

describe('who asks for too much of the web panel', () => {
  /** A connection that sends what it is told and reads nothing. */
  async function silent(text: string) {
    const { hostname, port } = new URL(panel.url);
    const socket = net.connect({ host: hostname, port: Number(port) });
    socket.on('error', () => undefined);
    socket.pause();
    await once(socket, 'connect');
    socket.write(text);
    return socket;
  }
  /** What an answer is, by how it starts. If it is not a refusal, the rest stays without being read. */
  const startOf = (socket: net.Socket) =>
    new Promise<string>((resolve) => {
      let said = '';
      const read = (piece: Buffer) => {
        said += piece;
        const [, code] = /"error":"(\w+)"/.exec(said) ?? [];
        if (!code && !said.startsWith('HTTP/1.1 200')) return;
        socket.off('data', read).pause();
        resolve(code ?? 'answered');
      };
      socket.on('data', read).resume();
    });
  const eventsOf = (person: Person) => `GET /api/events HTTP/1.1\r\nHost: panel\r\nCookie: ${person.cookie}\r\n\r\n`;

  it('the pages that do not read are cut, without filling the memory nor holding the others', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `u${i}`);
    panel = await startPanel({
      YAPYETI_URL: api.url,
      PANEL_USERS: await usersOf(['ana', ...names]),
      POLL_SECONDS: '0.1',
    });
    ana = await enter('ana');
    await ana.open();
    const idle = [];
    for (const name of names) {
      const person = await enter(name);
      for (let i = 0; i < 10; i++) idle.push(await silent(eventsOf(person)));
    }
    const text = 'x'.repeat(60_000);
    for (let round = 0; round < 40; round++) {
      for (let i = 0; i < 4; i++) api.add({ conversation: `${round} ${i} ${text}` });
      await ana.event('message', ({ message }) => message.text.startsWith(`${round} 3 `));
    }
    // The system can still take what waited for one of them, and then it is not behind until more comes. So more comes.
    let more = 0;
    await eventually(async () => {
      const start = `more ${more++} `;
      api.add({ conversation: start + text });
      await ana.event('message', ({ message }) => message.text.startsWith(start));
      expect(panel.logs.filter((line) => line.includes('it does not read'))).toHaveLength(idle.length);
    }, 40_000);
    expect(ana.isOver).toBe(false);
    expect((await ana.get('session')).user).toBe('ana');
    idle.forEach((socket) => socket.destroy());
  }, 60_000);

  it('a page that does not read has ten seconds to come back', async () => {
    // The long waits of the panel go by a clock that only moves when it is told to: a busy computer does not change them.
    const clock = `const { setTimeout: wait, clearTimeout: forget } = globalThis;
      const held = new Map();
      let [now, last] = [0, 0];
      globalThis.setTimeout = (run, ms, ...given) => {
        if (!(ms >= 1_000)) return wait(run, ms, ...given);
        const timer = { id: ++last, at: now + ms, run: () => run(...given), unref: () => timer };
        held.set(timer.id, timer);
        console.log('held ' + timer.id);
        return timer;
      };
      globalThis.clearTimeout = (timer) => held.delete(timer?.id) || forget(timer);
      process.on('SIGUSR2', () => {
        now += 1_000;
        console.log('a second');
        for (const timer of [...held.values()].filter(({ at }) => at <= now)) {
          held.delete(timer.id);
          console.log('over ' + timer.id);
          timer.run();
        }
      });`;
    await start({ NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(clock)}` });
    await ana.open();
    const idle = await silent(eventsOf(leo));
    const cutAt = () => panel.logs.findIndex((line) => line.includes('it does not read'));
    const secondsIn = (lines: string[]) => lines.filter((line) => line === 'a second').length;
    for (let second = 1; cutAt() < 0 && second <= 100; second++) {
      for (let i = 0; i < 4; i++) api.add({ conversation: `${second} ${i} ${'x'.repeat(60_000)}` });
      await ana.event('message', ({ message }) => message.text.startsWith(`${second} 3 `));
      panel.child.kill('SIGUSR2');
      await eventually(() => expect(secondsIn(panel.logs)).toBe(second));
    }
    // From the last time that it was behind: if the system takes what waited for it, it has another ten seconds.
    const untilCut = panel.logs.slice(0, cutAt());
    const [, timer] = untilCut.findLast((line) => line.startsWith('over ')).split(' ');
    expect(secondsIn(untilCut.slice(untilCut.indexOf(`held ${timer}`)))).toBe(10);
    expect(ana.isOver).toBe(false);
    idle.destroy();
  }, 60_000);

  it('somebody who writes a lot at once does not cut the pages that do read', async () => {
    await start();
    await Promise.all([ana.open(), leo.open()]);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 40; i++) api.add({ conversation: `${round} ${i} ${'\u0001'.repeat(60_000)}` });
      const last = `${round} 39 `;
      // It gets them, or it is told to load them.
      for (const person of [ana, leo])
        await eventually(() => {
          const isThere = person.of('message').some(({ message }) => message.text.startsWith(last));
          expect(isThere || person.of('reload').length > round).toBe(true);
        });
    }
    api.add({ conversation: 'the last one' });
    for (const person of [ana, leo]) await person.event('message', ({ message }) => message.text === 'the last one');
    expect([ana.isOver, leo.isOver]).toEqual([false, false]);
    expect(panel.logs.join()).not.toContain('it does not read');
  }, 60_000);

  it('the answers that a person asks for and does not read have a limit, and are not kept for ever', async () => {
    await start();
    // Six bytes each, and as many as fit twice in the 16 MB of a person: the network can take 6 MB by itself.
    for (let i = 0; i < 22; i++) api.add({ conversation: `${i} ${'\u0001'.repeat(60_000)}` });
    const path = `chats/${await ana.chat()}/messages`;
    const wires = await Promise.all(
      Array.from({ length: 12 }, () =>
        silent(`GET /api/${path} HTTP/1.1\r\nHost: panel\r\nCookie: ${ana.cookie}\r\n\r\n`),
      ),
    );
    let isOver = 0;
    for (const wire of wires) wire.once('close', () => isOver++);
    // Two of them are almost 16 MB, and a third one does not fit.
    const found = await Promise.all(wires.map(startOf));
    expect(found.toSorted()).toEqual([...Array(2).fill('answered'), ...Array(10).fill('busy')]);
    expect((await leo.get(path)).messages).toHaveLength(22);
    // The panel cuts after 20 seconds without reading, or 40 if something still went out in the first 20. The rest is for a
    // computer that is busy, and to ask.
    const since = Date.now();
    const isThereRoom = async () => expect((await ana.get(path)).status).toBe(200);
    await vi.waitFor(isThereRoom, { timeout: 70_000, interval: 500 });
    const took = Date.now() - since;
    expect(took).toBeLessThan(40_000 + 3_000);
    // Before, it would be that the network took them whole, and that there was nothing to cut.
    expect(took).toBeGreaterThan(15_000);
    wires.forEach((wire) => wire.resume());
    await eventually(() => expect(isOver).toBe(wires.length));
  }, 90_000);

  it('one that does not read does not stop the panel when even the refusal does not fit', async () => {
    const large = (letters: number) => api.add({ conversation: '\u0001'.repeat(letters) });
    for (let i = 0; i < 15; i++) large(60_000);
    await start();
    const path = `chats/${await ana.chat()}/messages`;
    const note = { id: 'note'.padEnd(20, '-'), text: '\u0001'.repeat(10_000) };
    await leo.get(path.replace('messages', 'notes'), { body: note });
    // Three answers that leave some 30 KB of the 16 MB of a person, where the note does not fit: 60 KB.
    const sizeOf = async () => (await (await leo.ask(path)).arrayBuffer()).byteLength;
    const wanted = (16 * 1_048_576 - 30_000) / 3;
    large(Math.floor((wanted - (await sizeOf())) / 6) - 50);
    expect(Math.abs((await sizeOf()) - wanted)).toBeLessThan(5_000);
    const wires: net.Socket[] = [];
    // Some systems take a whole answer by themselves, and then it no longer waits: another one goes in its place.
    const fill = async () => {
      for (let last = 'answered'; last === 'answered' && wires.length < 12; last = await startOf(wires.at(-1)))
        wires.push(await silent(`GET /api/${path} HTTP/1.1\r\nHost: panel\r\nCookie: ${ana.cookie}\r\n\r\n`));
    };
    // The answer says how the note is now, whole.
    const late = () =>
      ana.get(path.replace('messages', `notes/${note.id}`), { body: { text: 'Late', version: 9 } }).catch(() => 'cut');
    await eventually(async () => {
      await fill();
      expect(await late()).toMatchObject({ status: 503, error: 'busy' });
    });
    expect((await leo.get('session')).user).toBe('leo');
    wires.forEach((wire) => wire.destroy());
    await eventually(async () => expect(await late()).toMatchObject({ status: 409, error: 'changedBefore' }));
  }, 60_000);

  it('one that breaks where nobody expected is cut alone, and the panel goes on for the others', async () => {
    // Not even its refusal can be written: the server of Node.js fails for whoever brings this header.
    const broken = `import { ServerResponse } from 'node:http';
      const { writeHead } = ServerResponse.prototype;
      ServerResponse.prototype.writeHead = function (...given) {
        if (this.req.headers['x-broken']) throw new Error('nobody expected this');
        return Reflect.apply(writeHead, this, given);
      };`;
    await start({ NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(broken)}` });
    const ask = (path: string) =>
      fetch(`${panel.url}${path}`, {
        headers: { cookie: ana.cookie, 'x-broken': 'yes' },
        signal: AbortSignal.timeout(5_000),
      });
    // A file of the page, and a question: the first one fails outside of what the second one catches.
    for (const path of ['/look.js', '/api/session']) {
      expect(await failure(ask(path))).toBe('fetch failed');
      expect((await leo.get('session')).user).toBe('leo');
    }
  });

  it('a user has ten pages: the oldest is told, and leaves its place', async () => {
    await start();
    await ana.open();
    for (let i = 0; i < 10; i++) {
      const page = new Person(panel);
      page.cookie = ana.cookie;
      people.push(page);
      await page.open();
    }
    expect(ana.of('replaced')).toHaveLength(1);
    await eventually(() => expect(ana.isOver).toBe(true));
    // It does not take the place of another person.
    await leo.open();
    expect(leo.of('replaced')).toHaveLength(0);
  });

  it('a user who asks without end waits, and the others do not', async () => {
    await start();
    const all = await Promise.all(Array.from({ length: 100 }, () => ana.get('about')));
    const refused = all.filter(({ status }) => status === 429);
    expect(refused.length).toBeGreaterThan(20);
    expect(refused[0]).toMatchObject({ error: 'tooManyRequests', retryAfter: expect.any(Number) });
    expect((await leo.get('about')).status).toBe(200);
  });

  it('one person has a part of the questions to YapYeti, and the others have theirs', async () => {
    api.add({ conversation: 'hello' });
    await start();
    const chat = await ana.chat();
    let atOnce = 0;
    let most = 0;
    api.answers.findMessages = async (body) => {
      most = Math.max(most, ++atOnce);
      await sleep(150);
      atOnce--;
      return api.usual('findMessages', body);
    };
    const slow = Array.from({ length: 20 }, () => ana.get(`chats/${chat}/messages`));
    await sleep(50);
    const start_ = Date.now();
    expect((await leo.get(`chats/${chat}/messages`)).status).toBe(200);
    expect(Date.now() - start_).toBeLessThan(1_000);
    expect((await Promise.all(slow)).every(({ status }) => status === 200)).toBe(true);
    expect(most).toBeLessThanOrEqual(5);
  });

  it('a body that is too long, or is not JSON, is refused before anything', async () => {
    await start();
    const chat = 'aaaaaaaaaaaaaaaaaaaaaa';
    const raw = (body: string) =>
      fetch(`${panel.url}/api/chats/${chat}/messages`, {
        method: 'POST',
        headers: { cookie: ana.cookie, origin: ORIGIN },
        body,
      });
    expect((await raw(JSON.stringify({ text: 'x'.repeat(100_000) }))).status).toBe(413);
    for (const body of ['', '{', 'null', '[]', '"x"']) expect((await raw(body)).status, body).toBe(400);
    expect((await ana.get('login', { body: { user: 'x'.repeat(10_000) } })).status).toBe(413);
    api.add({ conversation: 'hello' });
    const known = await ana.chat();
    const long = await ana.get(`chats/${known}/messages`, {
      body: { id: 'long-text-0000000001', text: 'x'.repeat(10_001) },
    });
    expect(long).toMatchObject({ status: 413, error: 'textTooLong' });
    expect(api.asked('sendText')).toHaveLength(0);
  });

  it('a person cannot leave more than thirty messages waiting', async () => {
    api.add({ conversation: 'hello' });
    await start();
    await ana.open();
    const chat = await ana.chat();
    let end: () => void;
    const wait = new Promise<void>((resolve) => (end = resolve));
    api.answers.sendText = async (body) => {
      await wait;
      return api.usual('sendText', body);
    };
    const add = (person: Person, i: number) =>
      person.get(`chats/${chat}/messages`, {
        body: { id: `many-sends-of-${person === ana ? 'ana' : 'leo'}-${i}`, text: `number ${i}` },
      });
    for (let i = 0; i < 30; i++) expect((await add(ana, i)).status).toBe(202);
    expect(await add(ana, 30)).toMatchObject({ status: 429, error: 'tooManyPending' });
    expect((await add(leo, 0)).status).toBe(202);
    expect(api.asked('sendText')).toHaveLength(1);
    end();
    await eventually(() => expect(ana.of('send').filter(({ state }) => state === 'sent')).toHaveLength(31));
  });

  it('the log says what happened, without what was written nor who wrote it', async () => {
    api.add(
      { conversation: 'a private matter' },
      { from: ANA_HIDDEN, key: { remoteJidAlt: ANA }, name: 'Ana Private' },
    );
    await start();
    await ana.open();
    const chat = await ana.chat('Ana Private');
    await ana.get(`chats/${chat}/messages`, { body: { id: 'send-for-the-log-0001', text: 'my private answer' } });
    await ana.event('send');
    await new Person(panel).get('login', { body: { user: 'my-own-password', password: 'x' } });
    const logs = panel.logs.join('\n');
    expect(logs).toContain('login: ana');
    expect(logs).toContain('login refused: 401');
    expect(logs).not.toMatch(/private|15550100|20000000|my-own-password/i);
  });
});

it('the document of the web panel has its routes and its errors, and no other', () => {
  const folder = 'tools/web-panel';
  const read = (file: string) => readFileSync(`${folder}/${file}`, 'utf8');
  const document = read('API.md');
  const code = readdirSync(folder)
    .filter((file) => file.endsWith('.mjs'))
    .map(read)
    .join('\n');

  const inCode = [...read('panel.mjs').matchAll(ROUTE)];
  const documented = [...document.matchAll(/^\|`(GET|POST|DELETE) (\/api\/[^`?]+)[^`]*`\|(anybody|team|owner)\|/gm)];
  const shape = (method: string, path: string) => `${method} ${path.replace(/:\w+|\$\{ID\}/g, '*')}`;
  expect(inCode.length).toBeGreaterThan(10);
  expect(documented.map(([, method, path]) => shape(method, path)).sort()).toEqual(
    inCode.map(([, method, path]) => shape(method, path)).sort(),
  );

  const words = new Set([...document.matchAll(/`(\w+)`/g)].map(([, word]) => word));
  const codes = [...code.matchAll(/Refusal\([^)]*?'(\w+)'|error: '(\w+)'|\[\d{3}, '(\w+)'\]/g)].map((found) =>
    found.slice(1).find(Boolean),
  );
  expect(codes.length).toBeGreaterThan(30);
  expect([...new Set(codes)].filter((one) => !words.has(one) && one !== 'gone')).toEqual([]);
});

it('many requests in one connection do not fill the memory of the web panel', async () => {
  await start();
  const { hostname, port } = new URL(panel.url);
  const socket = net.connect({ host: hostname, port: Number(port) });
  let said = '';
  socket.on('data', (piece) => (said += piece));
  // The panel can also reset it, which is an error for this side.
  socket.on('error', () => undefined);
  const closed = new Promise((resolve) => socket.once('close', resolve));
  await once(socket, 'connect');
  socket.write('GET / HTTP/1.1\r\nHost: panel\r\n\r\n'.repeat(2_000));
  await closed;
  expect(said.split('HTTP/1.1 ').length - 1).toBeLessThan(2);
  const res = await new Promise<http.IncomingMessage>((resolve) => http.get(`${panel.url}/health`, resolve));
  expect(res.resume().statusCode).toBe(200);
});
