// The whole path, with everything real except WhatsApp: a Chromium with a simulated microphone opens the page, and YapYeti
// places and takes the calls on the simulated WhatsApp of test/support. The sound is measured at both ends.
//
//   npm run build && (cd tools/voip-browser-phone && npm ci) && node tools/voip-browser-phone/e2e/run.mjs
//
// It needs an empty PostgreSQL in DATABASE_CONNECTION_URI, and the Chromium of Playwright (`npx playwright-core install
// chromium`) or another one in CHROMIUM_PATH. Nothing reaches WhatsApp or the internet. The pictures go to e2e/.out.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

import { tone, wav } from '../../voip-asterisk-connector/e2e/tones.mjs';
import { userLine } from '../users.mjs';
import { walkLogo } from './logo.mjs';
import { measure } from './measure.mjs';
import { checkRing, checkTexts } from './scale.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../../..');
const OUT = join(HERE, '.out');
const API_PORT = Number(process.env.E2E_API_PORT ?? 38617);
const [WHATSAPP_PORT, VOIP_PORT, PORT, CONNECTOR_PORT, PAGE_PORT] = [1, 2, 3, 4, 5].map((i) => API_PORT + i);
const API = `http://127.0.0.1:${API_PORT}`;
const PAGE = `http://localhost:${PAGE_PORT}`;
const GLOBAL_KEY = randomBytes(16).toString('hex');
const TOKEN = randomBytes(16).toString('hex');
const PASSWORD = randomBytes(12).toString('hex');
const ANA = '15550100000';
const FORBIDDEN = '15550100009';
const NAME = '<img src=x onerror=alert(1)>Ana';
const RING_SECONDS = 5;
// Far enough from each other to tell them apart. The one of the browser is pulsed, as the noise filter of the browser
// takes out a sound that never changes.
const FROM_BROWSER = 700;
const FROM_WHATSAPP = 1_500;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const children = [];
const results = [];

// ---- the pieces

function run(name, args, env) {
  const child = spawn(process.execPath, args, { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (child.log += chunk));
  child.on('exit', () => writeFileSync(join(OUT, `${name}.log`), child.log));
  children.push(child);
  return child;
}

async function until(what, test, ms = 15_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve(test()).catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`It did not happen in ${ms} ms: ${what}`);
    await sleep(50);
  }
}

async function ask(url, body, key) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(key && { apikey: key }) },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json();
  assert.ok(response.ok, `${url} answered ${response.status}: ${JSON.stringify(answer).slice(0, 300)}`);
  return answer;
}
const api = (path, body, key = GLOBAL_KEY) => ask(`${API}/${path}`, body, key);
const whatsapp = (path, body) => ask(`http://127.0.0.1:${VOIP_PORT}/${path}`, body);
const calls = () => whatsapp('calls');
const lastCall = async () => (await calls()).at(-1);

/** Between the browser and the page, to cut the network without closing anything. */
const wires = new Set();
const relay = net.createServer((near) => {
  const far = net.connect(PORT, '127.0.0.1');
  const wire = [near, far];
  wires.add(wire);
  near.pipe(far).pipe(near);
  for (const side of wire) {
    side.on('error', () => undefined);
    side.on('close', () => {
      wire.forEach((other) => other.destroy());
      wires.delete(wire);
    });
  }
});
const cutNetwork = () => {
  for (const wire of wires) wire.forEach((side) => side.unpipe().pause());
};

async function startApi() {
  const env = {
    ...process.env,
    NODE_ENV: 'DEV',
    DATABASE_PROVIDER: 'postgresql',
    DATABASE_SAVE_DATA_INSTANCE: 'true',
    VOIP_ENABLED: 'true',
    VOIP_CONNECTOR_ALLOWED_HOSTS: `127.0.0.1:${CONNECTOR_PORT}`,
    CACHE_REDIS_ENABLED: 'false',
    CACHE_LOCAL_ENABLED: 'true',
    AUTHENTICATION_API_KEY: GLOBAL_KEY,
    SERVER_TYPE: 'http',
    SERVER_PORT: String(API_PORT),
    SERVER_URL: API,
    TELEMETRY_ENABLED: 'false',
    LOG_LEVEL: 'ERROR,WARN,INFO,LOG',
    LOG_BAILEYS: 'silent',
    SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
    SIMULATED_VOIP_PORT: String(VOIP_PORT),
  };
  execFileSync('npm', ['run', 'db:deploy'], { cwd: REPO, env, stdio: 'pipe' });
  const hooks = ['whatsapp', 'voip'].flatMap((name) => ['--import', `./test/support/simulated-${name}.mjs`]);
  const child = run('api', [...hooks, 'dist/main.js'], env);
  await until('the API starts', async () => {
    assert.equal(child.exitCode, null, child.log);
    return (await fetch(`${API}/`)).ok;
  }, 60_000);
}

let phone;
async function startPhone(key) {
  phone = run('phone', [join(HERE, '../phone.mjs')], {
    PATH: process.env.PATH,
    YAPYETI_URL: API,
    INSTANCE: 'support',
    INSTANCE_KEY: key,
    CONNECTOR_TOKEN: TOKEN,
    PHONE_USERS: [await userLine('ana', PASSWORD), await userLine('leo', PASSWORD)].join(','),
    PHONE_URL: PAGE,
    PORT: String(PORT),
    CONNECTOR_PORT: String(CONNECTOR_PORT),
    RING_SECONDS: String(RING_SECONDS),
  });
  await until('the phone starts', () => phone.log.includes('connector on port'));
}

// ---- the browser

let browser;
/** Keeps what the page sends to the speakers. The page does not know. */
function listenToSpeakers() {
  const { connect } = AudioNode.prototype;
  const taps = new WeakMap();
  window.heard = { rate: 0, pieces: [] };
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode) {
      let tap = taps.get(this.context);
      if (!tap) {
        tap = this.context.createScriptProcessor(4_096, 1, 1);
        tap.onaudioprocess = ({ inputBuffer }) => window.heard.pieces.push(inputBuffer.getChannelData(0).slice());
        connect.call(tap, to);
        taps.set(this.context, tap);
        window.heard.rate = this.context.sampleRate;
      }
      connect.call(this, tap);
    }
    return connect.call(this, to, ...rest);
  };
}

/** As a browser that asks each time. */
function slowMicrophone() {
  const { mediaDevices } = navigator;
  const open = mediaDevices.getUserMedia.bind(mediaDevices);
  window.tracks = [];
  mediaDevices.getUserMedia = async (what) => {
    await new Promise((resolve) => setTimeout(resolve, window.tracks.length ? 100 : 1_500));
    const stream = await open(what);
    window.tracks.push(...stream.getTracks());
    return stream;
  };
}

async function openPage(user, { permissions = ['microphone'], locale = 'en-US', before } = {}) {
  const context = await browser.newContext({ locale, permissions, viewport: { width: 1_280, height: 800 } });
  await context.addInitScript(listenToSpeakers);
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  page.problems = [];
  page.on('console', (message) => ['error', 'warning'].includes(message.type()) && !/ScriptProcessor/.test(message.text()) && page.problems.push(message.text()));
  page.on('pageerror', (error) => page.problems.push(String(error)));
  page.on('request', (request) => {
    if (!request.url().startsWith(PAGE)) page.problems.push(`it asked for ${request.url()}`);
  });
  await page.goto(PAGE);
  if (user) await signIn(page, user, PASSWORD);
  return page;
}
async function signIn(page, user, password) {
  await page.fill('#user', user);
  await page.fill('#password', password);
  await page.click('#login button');
}
async function ready(page) {
  await page.locator('#place:enabled').waitFor();
  if (await page.locator('#allow').isVisible()) await page.click('#allow');
  await page.locator('#microphone').waitFor({ state: 'hidden' });
}
const says = (page, id, text) => page.locator(`#${id}`, { hasText: text }).waitFor({ timeout: 15_000 });
/** `isStill` waits for the camera, which takes a second: not while a call is about to end. */
async function picture(page, name, { isStill } = {}) {
  for (const [size, width, height] of [['desktop', 1_280, 800], ['mobile', 390, 844]]) {
    await page.setViewportSize({ width, height });
    if (isStill)
      await page.evaluate(() => {
        const moves = document.getAnimations().filter((one) => one instanceof CSSTransition);
        return Promise.all(moves.map(({ finished }) => finished.catch(() => undefined)));
      });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `${name} is ${overflow} px wider than the screen (${size})`);
    await checkTexts(page, `${name}, ${size}`);
    await page.screenshot({ path: join(OUT, `${name}-${size}.png`) });
  }
}
/** With the keyboard only. */
async function pressOn(page, id) {
  for (let i = 0; i < 12; i++) {
    if (await page.evaluate(() => document.activeElement.id) === id) return page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
  }
  throw new Error(`the keyboard does not reach ${id}`);
}
async function dial(page, number = ANA) {
  await page.fill('#number', `+${number}`);
  await page.press('#number', 'Enter');
}
async function activeCall(page) {
  const before = (await calls()).length;
  await dial(page);
  await until('the call is placed', async () => (await calls()).length > before);
  const { id } = await lastCall();
  await whatsapp('answer', { id });
  await says(page, 'call-state', /On the call|En llamada/);
  return id;
}
async function endsWithin(id, ms) {
  const from = Date.now();
  await until(`the call ${id} ends`, async () => (await calls()).find((call) => call.id === id).status === 'ended', ms);
  return Date.now() - from;
}

// ---- the sound

const heardByWhatsApp = async (id) => {
  const pcm = Buffer.from((await whatsapp('heard', { id })).pcm, 'base64');
  return Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32_768);
};
/** The page is only asked for what it heard when it does not matter: it keeps its thread busy, which also sends the voice. */
const clearBrowser = (page) => page.evaluate(() => void window.heard.pieces.splice(0));
const heardByBrowser = async (page) => {
  const { rate, text } = await page.evaluate(async () => {
    const { rate, pieces } = window.heard;
    const url = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(new Blob(pieces.splice(0)));
    });
    return { rate, text: url.split(',')[1] };
  });
  return { rate, samples: new Float32Array(new Uint8Array(Buffer.from(text, 'base64')).buffer) };
};

/** Three seconds of both speaking at once. */
async function measureBothWays(page, id) {
  await whatsapp('speak', { id, hz: FROM_WHATSAPP, ms: 6_000 });
  await sleep(1_500);
  await heardByWhatsApp(id);
  await clearBrowser(page);
  await sleep(3_000);
  const up = await heardByWhatsApp(id);
  const { rate, samples } = await heardByBrowser(page);
  return {
    browserToWhatsApp: measure(up, 16_000, FROM_BROWSER, FROM_WHATSAPP),
    whatsAppToBrowser: measure(samples, rate, FROM_WHATSAPP, FROM_BROWSER),
  };
}

async function check(name, test) {
  const from = Date.now();
  const measured = await test();
  results.push({ name, ms: Date.now() - from, ...(measured && { measured }) });
  console.log(`ok  ${name}${measured ? `  ${JSON.stringify(measured)}` : ''}`);
}

// ---- the calls

try {
  const microphone = join(OUT, 'microphone.wav');
  const pulse = Buffer.concat([tone(FROM_BROWSER, 300), Buffer.alloc(200 * 32)]);
  writeFileSync(microphone, wav(Buffer.concat(Array(20).fill(pulse))));
  await startApi();
  const { hash: key } = await api('instance/create', { instanceName: 'support', integration: 'WHATSAPP-BAILEYS', qrcode: true });
  await until('WhatsApp connects', async () => (await api('voip/status/support', {}, key)).connected, 30_000);
  await startPhone(key);
  relay.listen(PAGE_PORT, 'localhost');
  await once(relay, 'listening');
  browser = await chromium.launch({
    // The whole one, also without a window: the reduced one of Playwright has no microphone.
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${microphone}`],
  });

  let ana;
  await check('nobody comes in without the password', async () => {
    ana = await openPage();
    await ana.locator('#login').waitFor();
    await picture(ana, '01-sign-in');
    await signIn(ana, 'ana', 'not-the-password');
    await says(ana, 'login-error', 'not right');
    await picture(ana, '02-sign-in-wrong');
    ana.problems = []; // the 401, which the browser writes by itself
    await signIn(ana, 'ana', PASSWORD);
    await ana.locator('#logout').waitFor();
  });

  await check('the logo is read over each picture, by day and by night', async () => {
    const page = await openPage();
    await page.locator('#login').waitFor();
    const measured = await walkLogo(page, { out: OUT });
    assert.deepEqual(page.problems, []);
    await page.context().close();
    return measured;
  });

  await check('says that the instance has no connector, and does not let call', async () => {
    await says(ana, 'notice', 'no voice connector');
    assert.ok(await ana.locator('#place').isDisabled());
    await picture(ana, '03-no-connector');
    const connector = { url: `ws://127.0.0.1:${CONNECTOR_PORT}/call`, token: TOKEN, sharePeer: true };
    await api('voip/settings/support', { connector }, key);
    await api('voip/settings/support', { limits: { allowedDestinations: [ANA] } });
    await ready(ana);
    await picture(ana, '04-ready');
  });

  await check('says it without permission for the microphone', async () => {
    const page = await openPage('leo', {
      permissions: [],
      // Without a window the browser has already said no. In a real one, the first time it has not been asked.
      before: () => (navigator.permissions.query = async () => ({ state: 'prompt' })),
    });
    await page.locator('#allow').waitFor();
    await picture(page, '05-microphone-ask');
    await page.click('#allow');
    await says(page, 'microphone-text', 'does not let this page');
    await picture(page, '06-microphone-denied');
    await page.context().close();
  });

  await check('says it without https, without a microphone, and while it connects, in both languages', async () => {
    const far = await openPage('leo', { before: () => Object.defineProperty(window, 'isSecureContext', { value: false }) });
    await says(far, 'microphone-text', 'an address with https');
    assert.ok(await far.locator('#allow').isHidden());
    await picture(far, '18-without-https');
    await far.click('#language');
    await says(far, 'microphone-text', 'una dirección con https');
    await far.reload();
    await says(far, 'microphone-text', 'una dirección con https');
    await far.context().close();

    const none = await openPage('leo', {
      before: () => {
        navigator.mediaDevices.getUserMedia = async () => {
          throw new DOMException('', 'NotFoundError');
        };
      },
    });
    await ready(none);
    const before = (await calls()).length;
    await dial(none);
    await says(none, 'microphone-text', 'There is no microphone');
    await picture(none, '19-no-microphone');
    assert.equal((await calls()).length, before, 'nobody is called without a microphone');
    await none.context().close();

    const slow = await openPage('leo', {
      before: () => {
        window.WebSocket = class {
          static OPEN = 1;
          close() {}
        };
      },
    });
    await says(slow, 'notice', 'Connecting');
    await picture(slow, '20-connecting');
    await slow.context().close();
  });

  await check('a number that is not allowed says why', async () => {
    await dial(ana, FORBIDDEN);
    await says(ana, 'last', 'not allowed');
    await picture(ana, '07-not-allowed');
  });

  await check('outgoing call: sound both ways, mute, and hang up', async () => {
    await dial(ana);
    await until('the call is placed', async () => (await calls()).length === 1);
    await says(ana, 'call-state', 'Calling');
    await picture(ana, '08-calling');
    const { id } = await lastCall();
    await whatsapp('alert', { id });
    await says(ana, 'call-state', 'Ringing');
    await picture(ana, '08-ringing');
    await sleep(1_000);
    await whatsapp('answer', { id });
    await says(ana, 'call-state', 'On the call');
    await sleep(500);
    const early = await heardByWhatsApp(id);
    assert.ok(early.length / 16 < 1_500, `${early.length / 16} ms arrived in half a second: what was said while it rang`);
    const measured = await measureBothWays(ana, id);
    await picture(ana, '09-on-the-call');
    // 300 ms of each 500.
    assert.ok(measured.browserToWhatsApp.heardMs > 1_300, JSON.stringify(measured));
    assert.ok(measured.whatsAppToBrowser.heardMs > 2_500, JSON.stringify(measured));
    for (const { otherMs } of Object.values(measured)) assert.equal(otherMs, 0, JSON.stringify(measured));

    // How long the other person goes on hearing after the button: it is also how late they hear.
    await heardByWhatsApp(id);
    await ana.click('#mute');
    await sleep(3_000);
    const tail = await heardByWhatsApp(id);
    const pieces = Array.from({ length: Math.floor(tail.length / 320) }, (_, i) => tail.subarray(i * 320, (i + 1) * 320));
    const lastAt = pieces.findLastIndex((piece) => measure(piece, 16_000, FROM_BROWSER, FROM_WHATSAPP).heardMs);
    const heardAfterMuteMs = (lastAt + 1) * 20;
    await says(ana, 'call-state', 'Muted');
    await picture(ana, '10-muted');
    await heardByWhatsApp(id);
    // In all, longer than the page can be without sending sound.
    await sleep(8_000);
    const muted = measure(await heardByWhatsApp(id), 16_000, FROM_BROWSER, FROM_WHATSAPP);
    assert.equal(muted.heardMs, 0, JSON.stringify(muted));
    await ana.click('#mute');
    await sleep(1_000);
    await heardByWhatsApp(id);
    await sleep(1_500);
    const back = measure(await heardByWhatsApp(id), 16_000, FROM_BROWSER, FROM_WHATSAPP);
    assert.ok(back.heardMs > 600, JSON.stringify(back));

    await ana.click('#hangup');
    const hungUpInMs = await endsWithin(id, 2_000);
    await says(ana, 'last', 'You hung up');
    await picture(ana, '11-hung-up');
    return { ...measured, heardAfterMuteMs, mutedMs: muted.heardMs, backMs: back.heardMs, hungUpInMs };
  });

  await check('the other person hangs up', async () => {
    const id = await activeCall(ana);
    await whatsapp('hangup', { id });
    await says(ana, 'last', 'They hung up');
    await picture(ana, '12-they-hung-up');
    assert.equal(await ana.inputValue('#number'), `+${ANA}`, 'the number is not ready to call again');
    await ana.click('#other');
    assert.equal(await ana.inputValue('#number'), '');
    await ana.locator('#keypad').waitFor();
  });

  await check('outgoing call that is declined', async () => {
    await dial(ana);
    const { id } = await until('the call is placed', async () => {
      const call = await lastCall();
      return call.status !== 'ended' && call;
    });
    await whatsapp('reject', { id });
    await says(ana, 'last', 'They declined');
  });

  await check('outgoing call that nobody answers', async () => {
    await dial(ana);
    await says(ana, 'last', 'Nobody answered');
    const { id } = await lastCall();
    await endsWithin(id, 2_000);
    await picture(ana, '13-nobody-answered', { isStill: true });
  });

  await check('the keypad: writes, erases and calls, and the page has its font', async () => {
    const font = await ana.evaluate(async () => (await document.fonts.ready).check('16px Saira') && [...document.fonts].map(({ status }) => status));
    assert.deepEqual(font, ['loaded']);
    await ana.fill('#number', '');
    await sleep(600); // the keys do not answer to the mouse in their first half second
    for (const key of `+${ANA}9`) await ana.locator('#keypad button', { hasText: key }).click();
    await ana.click('#erase');
    assert.equal(await ana.inputValue('#number'), `+${ANA}`);
    const before = (await calls()).length;
    await ana.click('#place');
    await until('the call is placed', async () => (await calls()).length > before);
    const { id, peer } = await lastCall();
    assert.ok(peer.startsWith(ANA), 'another number was called');
    await ana.click('#hangup');
    await endsWithin(id, 2_000);
  });

  const leo = await openPage('leo', { locale: 'es-ES' });
  await ready(leo);
  const ringing = (id, from = ANA) => whatsapp('ring', { manager: 0, id, from: `${from}@s.whatsapp.net`, name: NAME });

  await check('incoming call: it rings for both, for longer than YapYeti waits for a connector, and one answers', async () => {
    await ringing('RING1');
    await Promise.all([ana, leo].map((page) => page.locator('#ring').waitFor()));
    const isSeen = await ana.locator('.booth img').first().evaluate(async (photo) => {
      await photo.decode(); // it fails if the photo did not come
      const { top, right, bottom, left } = photo.getBoundingClientRect();
      const isInside = bottom > 0 && right > 0 && top < innerHeight && left < innerWidth;
      return photo.naturalWidth > 0 && isInside && photo.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    });
    assert.ok(isSeen, 'the photo is not seen');
    await picture(leo, '14-incoming');
    await checkRing(leo);
    await picture(ana, '14-incoming-english', { isStill: true });
    await sleep(7_000);
    assert.ok(await ana.locator('#ring').isVisible());
    await pressOn(leo, 'answer');
    await says(leo, 'call-state', 'En llamada');
    await ana.locator('#ring').waitFor({ state: 'hidden', timeout: 1_000 });
    await says(ana, 'last', 'Somebody else answered');
    // As it was written, and never as HTML.
    assert.equal(await leo.locator('#call-name').textContent(), `Nombre en WhatsApp: ${NAME}`);
    const measured = await measureBothWays(leo, 'RING1');
    await picture(leo, '15-incoming-answered');
    assert.ok(measured.browserToWhatsApp.heardMs > 1_300, JSON.stringify(measured));
    assert.ok(measured.whatsAppToBrowser.heardMs > 2_500, JSON.stringify(measured));
    assert.equal(measured.browserToWhatsApp.otherMs + measured.whatsAppToBrowser.otherMs, 0, JSON.stringify(measured));
    await pressOn(leo, 'hangup');
    await endsWithin('RING1', 2_000);
    return measured;
  });

  await check('two people answer at the same moment: only one has the call', async () => {
    await ringing('RING2');
    await Promise.all([ana, leo].map((page) => page.locator('#ring').waitFor()));
    await Promise.all([ana, leo].map((page) => page.evaluate(() => document.getElementById('answer').click())));
    await until('one of them has it', async () => (await lastCall()).status === 'active');
    await sleep(500);
    const on = await Promise.all([ana, leo].map((page) => page.locator('#hangup').isVisible()));
    assert.deepEqual([...on].sort(), [false, true]);
    await [ana, leo][on.indexOf(true)].click('#hangup');
    await endsWithin('RING2', 2_000);
  });

  await check('incoming call that is declined', async () => {
    const before = (await calls()).length;
    await ringing('RING3');
    await ana.locator('#ring').waitFor();
    await ana.click('#decline');
    await Promise.all([says(ana, 'last', 'was declined'), says(leo, 'last', 'se ha rechazado')]);
    const { status } = await api('voip/status/support', { callId: 'RING3' }, key);
    assert.equal(status, 'rejected');
    assert.equal((await calls()).length, before, 'nobody picked it up');
  });

  await check('incoming call that nobody answers', async () => {
    await ringing('RING4');
    await ana.locator('#ring').waitFor();
    await sleep(1_500);
    await whatsapp('miss', { manager: 0, id: 'RING4', from: `${ANA}@s.whatsapp.net` });
    await says(ana, 'last', `Missed call: +${ANA}`);
    await ana.locator('#ring').waitFor({ state: 'hidden' });
    await picture(ana, '16-missed');
  });

  await check('the tab is closed during a call', async () => {
    const page = await openPage('ana');
    await ready(page);
    const id = await activeCall(page);
    await page.close();
    return { endedInMs: await endsWithin(id, 5_000) };
  });

  await check('the browser dies during a call', async () => {
    const page = await openPage('ana');
    await ready(page);
    const id = await activeCall(page);
    await page.context().close();
    return { endedInMs: await endsWithin(id, 5_000) };
  });

  await check('hangs up and calls again while the browser still opens the microphone: only one stays on', async () => {
    const page = await openPage('ana', { before: slowMicrophone });
    await ready(page);
    const before = (await calls()).length;
    await dial(page);
    await says(page, 'call-state', 'Opening the microphone');
    await picture(page, '21-opening-microphone');
    await page.click('#hangup');
    const id = await activeCall(page);
    await sleep(2_500);
    const live = () => page.evaluate(() => window.tracks.map(({ readyState }) => readyState).sort());
    assert.deepEqual(await live(), ['ended', 'live']);
    assert.equal((await calls()).length, before + 1, 'only the second one is placed');
    await page.click('#hangup');
    await endsWithin(id, 2_000);
    assert.deepEqual(await live(), ['ended', 'ended']);
    await page.context().close();
  });

  await check('the network is cut during a call, without closing anything', async () => {
    const id = await activeCall(ana);
    const from = Date.now();
    // When it comes back, the first answer is of a proxy without the service behind.
    let badAnswers = 0;
    await ana.route('**/session', (route) => (badAnswers++ ? route.continue() : route.fulfill({ status: 502, body: '<html>' })));
    cutNetwork();
    const [endedInMs, saidInMs] = await Promise.all([
      endsWithin(id, 8_000),
      says(ana, 'last', 'connection was lost').then(() => Date.now() - from),
    ]);
    // It comes back by itself, with nothing closed by the network.
    await ready(ana);
    assert.ok(badAnswers, 'it did not ask for the session');
    await ana.unroute('**/session');
    ana.problems = ana.problems.filter((text) => !/502|ERR_FAILED/.test(text)); // the one that was made here
    return { endedInMs, saidInMs };
  });

  await check('the button to hang up works with the network cut', async () => {
    const id = await activeCall(ana);
    cutNetwork();
    const from = Date.now();
    await ana.click('#hangup');
    await says(ana, 'last', 'You hung up');
    const saidInMs = Date.now() - from;
    const endedInMs = await endsWithin(id, 8_000);
    await says(ana, 'notice', 'No connection');
    await ready(ana);
    return { saidInMs, endedInMs };
  });

  await check('the network is cut while it rings: what happened with the call before does not come back', async () => {
    const id = await activeCall(ana);
    await ana.click('#hangup');
    await says(ana, 'last', 'You hung up');
    await endsWithin(id, 2_000);
    await ringing('RING5');
    await ana.locator('#ring').waitFor();
    cutNetwork();
    await ana.locator('#ring').waitFor({ state: 'hidden', timeout: 15_000 });
    await says(ana, 'notice', 'No connection');
    assert.equal(await ana.locator('#last').isVisible(), false, await ana.locator('#last').textContent());
    await whatsapp('miss', { manager: 0, id: 'RING5', from: `${ANA}@s.whatsapp.net` });
    await ready(ana);
  });

  await check('signing out during a call ends it', async () => {
    const id = await activeCall(ana);
    await ana.route('**/logout', (route) => route.abort());
    await ana.click('#logout');
    await says(ana, 'notice', 'You are still signed in');
    await ana.unroute('**/logout');
    ana.problems = ana.problems.filter((text) => !/502|ERR_FAILED/.test(text)); // the one that was made here
    await ana.click('#logout');
    await ana.locator('#login').waitFor();
    assert.equal(await ana.inputValue('#number'), '', 'whoever comes in next sees the number');
    assert.ok(!(await ana.locator('body').textContent()).includes(ANA), 'the page keeps the number, hidden');
    const endedInMs = await endsWithin(id, 2_000);
    await signIn(ana, 'ana', PASSWORD);
    await ready(ana);
    return { endedInMs };
  });

  await check('the service dies during a call', async () => {
    const id = await activeCall(ana);
    phone.kill('SIGKILL');
    const endedInMs = await endsWithin(id, 5_000);
    await says(ana, 'notice', 'No connection');
    await picture(ana, '17-no-connection');
    return { endedInMs };
  });

  await check('no call is left open, and no log has a number, a name, a password or a key', async () => {
    assert.deepEqual((await calls()).filter(({ status }) => status !== 'ended'), []);
    for (const secret of [ANA, FORBIDDEN, PASSWORD, TOKEN, key, GLOBAL_KEY, 'Ana'])
      assert.ok(!phone.log.includes(secret), 'the log of the phone has one');
    const own = [ana, leo].flatMap(({ problems }) => problems).filter((text) => !/ERR_CONNECTION|WebSocket|ERR_EMPTY/.test(text));
    assert.deepEqual(own, []);
  });
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`\n${results.length} checks passed`);
} catch (error) {
  console.error(error);
  if (phone) console.error(phone.log.slice(-2_000));
  for (const [at, page] of (browser?.contexts() ?? []).flatMap((context) => context.pages()).entries()) {
    console.error(`page ${at}`, page.problems, await page.locator('main').innerText().catch(() => ''));
    await page.screenshot({ path: join(OUT, `failed-${at}.png`) }).catch(() => undefined);
  }
  process.exitCode = 1;
} finally {
  await browser?.close();
  relay.close();
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  process.exit();
}
