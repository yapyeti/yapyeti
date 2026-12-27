// The whole path, with everything real except WhatsApp: a Chromium opens the page, and YapYeti has its database and the
// simulated WhatsApp of test/support. From the QR to a photo and a voice note, looking at every answer for a key.
//
//   npm run build && (cd tools/web-panel && npm ci) && node tools/web-panel/e2e/run.mjs
//
// It needs an empty PostgreSQL in DATABASE_CONNECTION_URI, and the Chromium of Playwright (`npx playwright-core install
// chromium`) or another one in CHROMIUM_PATH. Nothing reaches WhatsApp or the internet. The pictures go to e2e/.out.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

import { userLine } from '../users.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../../..');
const OUT = join(HERE, '.out');
const API_PORT = Number(process.env.E2E_API_PORT ?? 28640);
const [WHATSAPP_PORT, PANEL_PORT] = [API_PORT + 1, API_PORT + 2];
const API = `http://127.0.0.1:${API_PORT}`;
const PANEL = `http://localhost:${PANEL_PORT}`;
const GLOBAL_KEY = randomBytes(16).toString('hex');
const PASSWORD = randomBytes(12).toString('hex');
const INSTANCE = 'support';
const ANA = '15550100001';
const GROUP = '120363000000000001@g.us';
const NAME = '<img src=x onerror=alert(1)>Ana';
const HTML = '<script>alert(1)</script><img src=x onerror=alert(1)> javascript:alert(1) https://shop.example.test/a';

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const children = [];
const results = [];

function run(name, args, env) {
  const child = spawn(process.execPath, args, { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (child.log += chunk));
  child.on('exit', () => writeFileSync(join(OUT, `${name}.log`), child.log));
  children.push(child);
  return child;
}
// Also when something fails out of the way of the `finally`: what goes on would answer to the next time that this runs.
process.on('exit', () => children.forEach((child) => child.kill('SIGTERM')));
// It takes two minutes. If the browser stops answering, it does not stay here for ever.
setTimeout(() => {
  console.error('Not in time: the whole walk');
  process.exit(1);
}, 10 * 60_000).unref();

async function until(what, test, ms = 20_000) {
  const deadline = Date.now() + ms;
  for (let last; ; await sleep(50)) {
    try {
      const found = await test();
      if (found) return found;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) throw new Error(`Not in time: ${what}${last ? `. ${last.message}` : ''}`);
  }
}

const passed = (what, more = '') => {
  results.push(what);
  console.log(`ok  ${what}${more && ` (${more})`}`);
};

async function call(path, body, key = GLOBAL_KEY) {
  const res = await fetch(`${API}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { apikey: key, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  assert.ok(res.ok, `${path}: ${res.status}`);
  return res.json();
}
const whatsapp = async (path, body = {}) =>
  (await fetch(`http://127.0.0.1:${WHATSAPP_PORT}/${path}`, { method: 'POST', body: JSON.stringify(body) })).json();
const anaWrites = (id, message, more = {}) =>
  whatsapp('emit', {
    event: 'messages.upsert',
    data: {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: `${ANA}@s.whatsapp.net`, fromMe: false, id, ...more.key },
          message,
          messageTimestamp: Math.floor(Date.now() / 1_000),
          pushName: more.name ?? NAME,
        },
      ],
    },
  });

/** A picture of 80 by 60 points, of one colour, and a second of a tone. */
const picture = () =>
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=orange:s=80x60',
    '-frames:v',
    '1',
    '-f',
    'image2pipe',
    '-c:v',
    'png',
    '-',
  ]);
const tone = () =>
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=2', '-f', 'wav', '-']);

let browser;
try {
  const env = {
    ...process.env,
    DATABASE_PROVIDER: 'postgresql',
    DATABASE_SAVE_DATA_INSTANCE: 'true',
    DATABASE_SAVE_DATA_NEW_MESSAGE: 'true',
    AUTHENTICATION_API_KEY: GLOBAL_KEY,
    CACHE_REDIS_ENABLED: 'false',
    CACHE_LOCAL_ENABLED: 'true',
    SERVER_TYPE: 'http',
    SERVER_PORT: String(API_PORT),
    SERVER_URL: API,
    TELEMETRY_ENABLED: 'false',
    LOG_LEVEL: 'ERROR,WARN',
    LOG_BAILEYS: 'silent',
    SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
  };
  for (const port of [API_PORT, WHATSAPP_PORT, PANEL_PORT])
    await assert.rejects(fetch(`http://127.0.0.1:${port}`), `The port ${port} is in use: see E2E_API_PORT.`);
  execFileSync('npm', ['run', 'db:deploy'], { cwd: REPO, env, stdio: 'ignore' });
  run('yapyeti', ['--import', './test/support/simulated-whatsapp.mjs', 'dist/main.js'], env);
  await until('YapYeti answers', async () => (await fetch(API)).ok, 120_000);
  await whatsapp('unlink');
  const { hash: key } = await call('instance/create', { instanceName: INSTANCE, integration: 'WHATSAPP-BAILEYS' });

  const panel = run('panel', ['--import', './test/support/sdk-from-source.mjs', 'tools/web-panel/panel.mjs'], {
    PATH: process.env.PATH,
    YAPYETI_URL: API,
    INSTANCE,
    INSTANCE_KEY: key,
    PANEL_USERS: `${await userLine('eva', PASSWORD)},${await userLine('leo', PASSWORD)}`,
    PANEL_OWNERS: 'eva',
    PORT: String(PANEL_PORT),
  });
  await until('the panel starts', () => panel.log.includes('panel on port'));

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  /** All that the browser is told, and what goes wrong in it. */
  const said = [];
  const reading = [];
  /** The answers that no page has taken whole. The browser does not give what came of them. */
  const halfway = new Set();
  const problems = [];
  const elsewhere = [];
  /** Another tab of a browser. */
  async function openTab(context) {
    const page = await context.newPage();
    const keepAnswer = async (req) => {
      const res = await req.response();
      halfway.delete(res);
      const body = await res.text().catch(() => '');
      // A tab that is closed meanwhile takes away the ones that only the browser sees.
      const headers = await res.allHeaders().catch(() => res.headers());
      said.push([res.url(), JSON.stringify(headers), body].join('\n'));
    };
    page.on('response', (res) => halfway.add(res));
    page.on('requestfinished', (req) => reading.push(keepAnswer(req)));
    page.on(
      'request',
      (req) => !/^(blob:|data:)/.test(req.url()) && !req.url().startsWith(PANEL) && elsewhere.push(req.url()),
    );
    page.on('dialog', (dialog) => problems.push(`a dialog: ${dialog.message()}`) && dialog.dismiss());
    page.on(
      'console',
      (message) => message.type() === 'error' && problems.push(`${message.text()} ${message.location().url}`),
    );
    page.on('pageerror', (error) => problems.push(error.message));
    await page.goto(PANEL);
    return page;
  }
  async function open(user, viewport) {
    const page = await openTab(await browser.newContext({ viewport, locale: 'en-US' }));
    await signIn(page, user);
    return page;
  }
  /** What the page calls each thing: it is the same in every language. */
  const key$ = (name) => `[data-key="${name}"]`;
  async function signIn(page, user) {
    await page.fill(key$('user'), user);
    await page.fill(key$('password'), PASSWORD);
    await page.click(key$('enter'));
    await page.waitForSelector('#app:not([hidden])');
  }
  const choose = async (page, name) => {
    // In a phone, the menu is with the list of chats, and not in an open one.
    if (await page.isVisible(key$('back'))) await page.click(key$('back'));
    await page.click(key$('menu'));
    await page.click(key$(name));
  };
  const owner = await open('eva', { width: 1200, height: 800 });
  const team = await open('leo', { width: 390, height: 800 });
  const keep = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  await choose(owner, 'm-about');
  assert.match(await owner.textContent('#page'), /This system uses Evolution API/);
  passed('two people sign in, and see the notice of the license');

  for (const page of [owner, team]) await page.click(key$('line'));
  await team.waitForSelector('#page >> text=Ask the owner to connect it');
  assert.equal(await team.locator(`${key$('show-qr')}, ${key$('use-code')}`).count(), 0);
  await owner.click(key$('show-qr'));
  const qr = await owner.waitForSelector('.qr img');
  await until('the QR is seen', () => qr.evaluate((image) => image.naturalWidth > 50));
  await keep(owner, '1-qr');
  await owner.click(key$('use-code'));
  await owner.fill(key$('number'), '+1 555 010 0000');
  await owner.click(key$('get-code'));
  const code = (await owner.textContent('.code')).trim();
  assert.match(code, /^[A-Z\d]{8}$/);
  passed('the owner sees the QR and a code, and the team neither', code.replace(/./g, '*'));

  await whatsapp('link');
  for (const page of [owner, team]) await page.waitForSelector('#app[data-light=on]');
  await owner.click(key$('to-inbox'));
  await team.click(key$('brand'));
  passed('the phone reads it, and both pages say that it is connected');

  const before = Date.now();
  await anaWrites('IN1', { conversation: HTML });
  for (const page of [owner, team]) await page.waitForSelector('#rows .row');
  passed('a chat appears by itself when somebody writes', `${Date.now() - before} ms`);
  for (const page of [owner, team]) {
    await page.click('#rows .row');
    await page.waitForSelector('#log .message');
  }
  assert.ok((await team.textContent('#log')).includes(HTML));
  assert.equal(await team.textContent(key$('title')), NAME);
  assert.deepEqual(await team.$$eval('#log a', (links) => links.map(({ href }) => href)), [
    'https://shop.example.test/a',
  ]);
  assert.equal(await team.locator('#log img, #log script, #rows img, #rows script, #head img').count(), 0);
  passed('HTML is seen as it was written, and only an address of the web is a link');

  const then = Date.now();
  await anaWrites('IN2', { conversation: 'Do you open on Sunday?' });
  await team.waitForSelector('#log >> text=Do you open on Sunday?');
  const took = Date.now() - then;
  assert.ok(took < 6_000, `${took} ms`);
  passed('a new message is on the open page in seconds', `${took} ms`);

  // The panel asks for the chats again, and they are still unread.
  const refreshed = () => owner.waitForTimeout(7_000);
  const unreadOf = (page) => page.textContent('#rows .row');
  await refreshed();
  for (const page of [owner, team]) {
    assert.match(await unreadOf(page), /2 unread/);
    assert.equal(await page.isVisible(key$('read')), true);
  }
  passed('who writes stays unread until somebody reads it');

  // The phone says that who writes can see when it is read.
  const receipts = { tag: 'category', attrs: { name: 'readreceipts', value: 'all' } };
  const privacy = { tag: 'iq', attrs: { type: 'result' }, content: [{ tag: 'privacy', content: [receipts] }] };
  await whatsapp('reply', { match: '"xmlns":"privacy"', node: privacy });
  const [read] = await Promise.all([owner.waitForResponse(/\/read$/), owner.click(key$('read'))]);
  assert.equal(read.status(), 200);
  for (const page of [owner, team]) await page.waitForSelector(key$('read'), { state: 'detached' });
  await refreshed();
  for (const page of [owner, team]) {
    assert.doesNotMatch(await unreadOf(page), /unread/);
    assert.equal(await page.isVisible(key$('read')), false);
  }
  passed('who marks a chat as read does it for every page');

  const write = async (text) => {
    await team.fill(key$('write'), text);
    await team.click(key$('send'));
  };
  const own = (page, text) => page.locator('#log .message.mine', { hasText: text });
  /** Among the messages of WhatsApp, and no longer as something that goes out. */
  const isStored = (page, text) =>
    own(page, text).and(page.locator(':has(time[datetime])')).waitFor({ timeout: 60_000 });
  const sentTimes = async () => {
    const sent = await (await fetch(`http://127.0.0.1:${WHATSAPP_PORT}/sent`)).json();
    return sent.filter(({ tag }) => tag === 'message').length;
  };
  /** The network of the team, for what it sends. */
  const POSTS = '**/api/chats/*/messages';
  const onPost = (work) =>
    team.route(POSTS, (route) => (route.request().method() === 'POST' ? work(route) : route.continue()));
  let isSeen;
  const seen = new Promise((resolve) => (isSeen = resolve));
  await onPost((route) => seen.then(() => route.continue()));
  await write('We do, from ten.\nSee you!');
  await own(team, 'Sending').waitFor();
  isSeen();
  for (const page of [owner, team]) await isStored(page, 'We do, from ten.');
  await until('it is once', async () => (await own(team, 'We do, from ten.').count()) === 1);
  assert.equal(await sentTimes(), 1);
  await team.unroute(POSTS);
  passed('the answer goes out once, and is on both pages');

  const taken = [];
  await onPost(async (route) => {
    const response = await route.fetch({ headers: { ...route.request().headers(), origin: PANEL } });
    taken.push({ id: route.request().postDataJSON().id, status: response.status() });
    await (taken.length < 3 ? route.abort() : route.fulfill({ response }));
  });
  await write('Are you still there?');
  await until('the page asks until it has an answer', () => taken.length === 3);
  assert.deepEqual(taken, Array(3).fill({ id: taken[0].id, status: 202 }));
  await isStored(team, 'Are you still there?');
  await until('it is once', async () => (await own(team, 'Are you still there?').count()) === 1);
  await team.unroute(POSTS);
  assert.equal(await sentTimes(), 2);
  passed('if the answers of the panel are lost, the page asks again for the same message, and it goes out once');

  const otherTab = await openTab(team.context());
  await otherTab.waitForSelector('#rows .row');
  let tries = 0;
  await onPost((route) => (tries++ ? route.fulfill({ status: 401, json: { error: 'signedOut' } }) : route.abort()));
  await write('Who knows?');
  await team.waitForSelector('#login:not([hidden])');
  await team.unroute(POSTS);
  const [{ name: cookie, value }] = await team.context().cookies();
  await signIn(team, 'leo');
  const { status: asBefore } = await fetch(`${PANEL}/api/chats`, { headers: { cookie: `${cookie}=${value}` } });
  assert.equal(asBefore, 401);
  await own(team, 'It may have been sent').waitFor();
  assert.equal(await team.inputValue(key$('write')), '');
  await team.click('#log >> text=It was sent: clear this');
  await until('it is not there', async () => (await own(team, 'Who knows?').count()) === 0);
  assert.equal(await sentTimes(), 2);
  passed('if the session ends meanwhile, the page says that it may have been sent, and leaves it to the person');

  // This tab had the session of before, which is over.
  await anaWrites('IN3', { conversation: 'Is anybody there?' });
  await otherTab.waitForSelector('#rows .row >> text=Is anybody there?');
  assert.equal(await otherTab.isVisible('#login'), false);
  await otherTab.close();
  passed('the other tab of who signs in again goes on, with the new session');
  const cuts = problems.splice(0).filter((one) => !/ERR_FAILED|status of 40[14]/.test(one));
  assert.deepEqual(cuts, []);

  const store = async (route, data) => {
    const { key: sentKey } = await call(`message/${route}/${INSTANCE}`, { number: ANA, ...data }, key);
    const { messages } = await call(`chat/findMessages/${INSTANCE}`, { where: { key: { id: sentKey.id } } }, key);
    return messages.records[0].message;
  };
  const { imageMessage } = await store('sendMedia', { mediatype: 'image', media: picture().toString('base64') });
  const { audioMessage } = await store('sendWhatsAppAudio', { audio: tone().toString('base64') });
  await anaWrites('PHOTO', { imageMessage: { ...imageMessage, caption: 'This one' } });
  await anaWrites('NOTE', { audioMessage });
  const page = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`;
  const fake = await store('sendMedia', {
    mediatype: 'document',
    fileName: 'a.svg',
    media: Buffer.from(page).toString('base64'),
  });
  await anaWrites('FAKE', { imageMessage: { ...fake.documentMessage, mimetype: 'image/jpeg', caption: 'A trick' } });

  const show = async (text) => {
    const item = owner.locator('#log .message:not(.mine)', { hasText: text });
    await item.locator('[data-key^="file-"]').click();
    return item;
  };
  const photo = await (await (await show('This one')).locator('.media img')).elementHandle();
  await until('the photo is seen', () => photo.evaluate((image) => image.naturalWidth === 80));
  passed('a photo that arrives is seen');
  const sound = await (await show('Voice note')).locator('.media audio').elementHandle();
  await until('the note plays', () => sound.evaluate((audio) => audio.currentTime > 0.5 && audio.duration > 1));
  passed('a voice note that arrives is heard');
  assert.deepEqual(problems, []);
  // It was stored as a document, so YapYeti cannot open it as a photo. One that it can is in the tests of the service.
  const trick = await show('A trick');
  const why = await until(
    'the page says that it cannot be seen',
    async () => /no longer has this file|cannot be shown/.exec(await trick.textContent())?.[0],
  );
  assert.equal(await owner.locator('#log img').count(), 1);
  // The browser writes the status by itself.
  const others = problems.splice(0).filter((one) => !/status of 4(04|15)/.test(one));
  assert.deepEqual(others, []);
  passed('a photo that is not one is not shown, and the page says so', why);

  const inGroup = { name: 'Ivan', key: { remoteJid: GROUP, participant: `${ANA}@s.whatsapp.net` } };
  await anaWrites('GROUP1', { conversation: 'Who has the book?' }, inGroup);
  const row = owner.locator('#rows .row', { hasText: 'Who has the book?' });
  assert.equal(await row.locator('.name').textContent(), 'Group');
  // As WhatsApp says all the groups when it connects.
  await whatsapp('emit', {
    event: 'groups.update',
    data: [{ id: GROUP, subject: 'Reading club', participants: [{ id: `${ANA}@s.whatsapp.net` }] }],
  });
  await anaWrites('GROUP2', { conversation: 'I have it' }, inGroup);
  await owner.locator('#rows .row', { hasText: 'Reading club' }).click();
  await owner.locator('#log .message', { hasText: 'I have it' }).waitFor();
  assert.equal(await owner.textContent(key$('title')), 'Reading club');
  assert.match(await owner.textContent('#log .author'), /^Ivan/);
  passed('a group has its own name, and not the one of whoever writes in it');
  await keep(owner, '2-owner');
  await keep(team, '3-team-mobile');

  // A tab that was stopped, because there were too many, hears nothing more of the service.
  const status = { yapyeti: 'ok', whatsapp: 'connected', sending: 'ok', history: { isArriving: false } };
  const events = Object.entries({ status, ready: {}, replaced: {} });
  const body = events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  const stopped = await openTab(team.context());
  await stopped.route('**/api/events', (route) => route.fulfill({ contentType: 'text/event-stream', body }));
  await stopped.reload();
  await stopped.waitForSelector('#notices >> text=open in too many places');
  await stopped.locator('#rows .row', { hasText: NAME }).click();
  await stopped.fill(key$('write'), 'Only for who wrote it');
  const went = [];
  let letGo;
  const isLetGo = new Promise((resolve) => (letGo = resolve));
  await onPost(async (route) => {
    went.push(route.request().postDataJSON().text);
    const response = await route.fetch({ headers: { ...route.request().headers(), origin: PANEL } });
    await isLetGo;
    await route.fulfill({ response });
  });
  const sentBefore = await sentTimes();
  await write('The first');
  await write('The second');
  await until('the first is on its way', () => went.length === 1);
  await choose(team, 'm-out');
  await team.click(key$('leave-now'));
  for (const page of [team, stopped]) await page.waitForSelector('#login:not([hidden])');
  passed('who signs out leaves the chats on no tab, not even on one that was stopped');

  await signIn(team, 'eva');
  await until('nothing is left of who was in', async () => (await stopped.inputValue(key$('write'))) === '');
  await stopped.close();
  letGo();
  await until('the first goes out', async () => (await sentTimes()) === sentBefore + 1, 60_000);
  await sleep(1_500);
  assert.deepEqual(went, ['The first']);
  await team.unroute(POSTS);
  passed('what a person wrote does not go out as another one who signs in after');

  await choose(team, 'm-out');
  await team.waitForSelector('#login:not([hidden])');
  assert.equal(await team.evaluate(async () => (await fetch('/api/chats')).status), 401);
  passed('who signs out sees nothing else');

  // Before the browser is closed: the last ones are still being read.
  await Promise.all(reading);
  const headers = [...halfway].map((res) => JSON.stringify(res.headers()));
  const all = [...said, ...headers, panel.log].join('\n');
  for (const secret of [key, GLOBAL_KEY, PASSWORD]) assert.ok(!all.includes(secret), 'a secret came out');
  assert.ok(said.length > 15);
  assert.deepEqual(elsewhere, []);
  problems.splice(0, problems.length, ...problems.filter((one) => !one.includes('status of 401')));
  assert.deepEqual(problems, []);
  passed(
    'no answer has a key, and the page asked nobody else for anything',
    `${said.length} answers whole, and the headers of ${halfway.size} more`,
  );
  console.log(`\n${results.length} of ${results.length}. The pictures are in ${OUT}`);
} finally {
  await browser?.close();
  for (const child of children.toReversed()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
}
