// The panel under load: k6 plays the people who sign in, read and answer, and this file the open pages, the ones that do not
// read, and whoever writes to the account. YapYeti is the simulated one of test/support, so what is measured is the panel.
// Ends with 1 if a limit is passed, here or in load.js.
//
//   node tools/web-panel/load/run.mjs
//
// It needs k6 (or its path in K6_PATH). DURATION is `10m` unless it says another one, in minutes or seconds. Nothing reaches
// WhatsApp or the internet. The logs go to load/.out.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { INSTANCE, KEY, startYapYeti } from '../../../test/support/simulated-yapyeti.mts';
import { userLine } from '../users.mjs';

// The container has 512 MB.
const MAX_PANEL_MB = 400;
const PEOPLE = 20;
const PAGES_PER_PERSON = 6; // with the ones that do not read, 140 of the 200 that fit
const SILENT = 20;
const CHATS = 400;
const WRITE_EVERY_MS = 250;
/** The panel asks each 3 seconds. */
const MAX_LATE_MS = 5_000;
const SAMPLE_MS = 1_000;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../../..');
const OUT = join(HERE, '.out');
const PORT = Number(process.env.LOAD_PORT ?? 28741);
const PANEL = `http://localhost:${PORT}`;
const DURATION = process.env.DURATION ?? '10m';
const PASSWORD = randomBytes(16).toString('hex');
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(150_000)]);
const VIDEO = randomBytes(15 * 1_048_576);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const children = [];
const failures = [];

function run(name, command, args, env) {
  const child = spawn(command, args, { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (child.log += chunk));
  child.on('error', (error) => (child.log += error));
  child.on('exit', () => writeFileSync(join(OUT, `${name}.log`), child.log));
  children.push(child);
  return child;
}
const limit = (name, value, isRight) => {
  console.log(`${isRight ? 'ok ' : 'RED'} ${name}: ${value}`);
  if (!isRight) failures.push(name);
};
const megabytes = (child) => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)]).toString()) / 1_024;
const percentile = (values, part) => values.toSorted((a, b) => a - b)[Math.floor(values.length * part)];

// ---- the account

const api = await startYapYeti();
const numberOf = (i) => `1555010${String(i).padStart(4, '0')}`;
function fill() {
  const now = Math.floor(Date.now() / 1_000);
  for (let i = 0; i < CHATS; i++) {
    const more = { from: numberOf(i), name: `Person ${i}`, at: now - 60 - i };
    for (let message = 0; message < 10; message++)
      api.add({ conversation: `message ${message}` }, { ...more, at: more.at - message });
    if (i % 4) continue;
    const photo = api.add({ imageMessage: { mimetype: 'image/jpeg', fileLength: PHOTO.length } }, more);
    api.files[photo.key.id] = PHOTO;
  }
  const video = api.add(
    { videoMessage: { mimetype: 'video/mp4', fileLength: VIDEO.length } },
    { from: numberOf(0), name: 'Person 0' },
  );
  api.files[video.key.id] = VIDEO;
}

// ---- the pages

const latenesses = [];
let events = 0;
let isOver = false;
const signIn = async (user) => {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${PANEL}/api/login`, {
      method: 'POST',
      headers: { origin: PANEL, 'content-type': 'application/json' },
      body: JSON.stringify({ user, password: PASSWORD }),
    });
    if (res.ok) return res.headers.get('set-cookie').split(';')[0];
    await sleep(500 + Math.random() * 500);
  }
  throw new Error(`${user} did not come in`);
};
/** Measures how long a message takes to be on the page, from when it was written. */
async function openPage(cookie, leaving) {
  const res = await fetch(`${PANEL}/api/events`, { headers: { cookie }, signal: leaving });
  if (!res.ok) throw new Error(`a page did not open: ${res.status}`);
  let waiting = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const parts = (waiting + chunk).split('\n\n');
    waiting = parts.pop();
    for (const part of parts) {
      events++;
      const [, at] = /^event: message\n.*"text":"written at (\d+)/.exec(part) ?? [];
      if (at) latenesses.push(Date.now() - Number(at));
    }
  }
  if (!isOver) failures.push('a page was cut');
}
async function openSilent(cookie) {
  const socket = net.connect({ host: 'localhost', port: PORT });
  socket.on('error', () => undefined);
  socket.pause();
  await once(socket, 'connect');
  socket.write(`GET /api/events HTTP/1.1\r\nHost: localhost\r\nCookie: ${cookie}\r\n\r\n`);
  return socket;
}
async function write() {
  for (let i = 0; !isOver; i++) {
    const from = numberOf(i % CHATS);
    api.unread[`${from}@s.whatsapp.net`] = 1;
    api.add({ conversation: `written at ${Date.now()} ${'x'.repeat(500)}` }, { from, name: `Person ${i % CHATS}` });
    await sleep(WRITE_EVERY_MS);
  }
}

try {
  fill();
  const people = Array.from({ length: PEOPLE }, (_, i) => `person${i}`);
  const lines = await Promise.all([...people, 'silent0', 'silent1'].map((name) => userLine(name, PASSWORD)));
  const panel = run(
    'panel',
    process.execPath,
    ['--max-old-space-size=256', '--import', './test/support/sdk-from-source.mjs', 'tools/web-panel/panel.mjs'],
    {
      PATH: process.env.PATH,
      YAPYETI_URL: api.url,
      INSTANCE,
      INSTANCE_KEY: KEY,
      PANEL_USERS: lines.join(','),
      PANEL_OWNERS: 'person0',
      PORT: String(PORT),
    },
  );
  while (!panel.log.includes('panel on port')) {
    if (panel.exitCode !== null) throw new Error(`the panel did not start: ${panel.log}`);
    await sleep(100);
  }

  const leaving = new AbortController();
  for (const person of people) {
    const cookie = await signIn(person);
    for (let i = 0; i < PAGES_PER_PERSON; i++)
      openPage(cookie, leaving.signal).catch((error) => !isOver && failures.push(error.message));
  }
  const silent = [];
  for (let i = 0; i < SILENT; i++) silent.push(await openSilent(await signIn(`silent${i % 2}`)));

  void write();
  const samples = [];
  const sampling = setInterval(() => panel.exitCode === null && samples.push(megabytes(panel)), SAMPLE_MS);
  const asked = api.requests.length;
  const startedAt = Date.now();
  const k6 = run('k6', process.env.K6_PATH ?? 'k6', ['run', '--no-usage-report', '--quiet', join(HERE, 'load.js')], {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PANEL,
    PASSWORD,
    PEOPLE: String(PEOPLE),
    DURATION,
  });
  const [status] = await once(k6, 'close');
  const seconds = (Date.now() - startedAt) / 1_000;
  clearInterval(sampling);
  isOver = true;
  console.log(k6.log);
  limit('the limits of k6', `ended with ${status}`, status === 0);
  limit('the panel is still there', panel.exitCode ?? 'yes', panel.exitCode === null);

  const pages = PEOPLE * PAGES_PER_PERSON;
  const late = percentile(latenesses, 0.95);
  const expected = Math.floor(seconds / (WRITE_EVERY_MS / 1_000)) * pages * 0.8;
  limit(
    `messages that reached the ${pages} pages, of ${Math.floor(expected / 0.8)}`,
    latenesses.length,
    latenesses.length > expected,
  );
  limit('how late they were, in ms (95 %)', late, late < MAX_LATE_MS);
  const newest = api.requests
    .slice(asked)
    .filter(({ route, body }) => route === 'findMessages' && !body.where.key && !body.where.id);
  // One each 3 seconds, and some more when a page of messages was not enough.
  limit(
    `questions for new messages in ${seconds.toFixed(0)} s`,
    newest.length,
    newest.length > 0 && newest.length < seconds,
  );
  limit('the most memory of the panel, in MB', Math.max(...samples).toFixed(0), Math.max(...samples) < MAX_PANEL_MB);
  const twice = api.asked('sendText').map(({ body }) => body.text);
  limit(
    `messages sent twice, of ${twice.length}`,
    twice.length - new Set(twice).size,
    twice.length > 0 && new Set(twice).size === twice.length,
  );
  const secrets = [KEY, PASSWORD].filter((secret) => panel.log.includes(secret)).length;
  limit('keys and numbers in the log of the panel', secrets, secrets === 0 && !/1555\d{7}/.test(panel.log));
  console.log(
    `    ${events} events, ${silent.length} pages that did not read, memory from ${samples[0].toFixed(0)} to ${samples.at(-1).toFixed(0)} MB`,
  );
  writeFileSync(join(OUT, 'memory.json'), JSON.stringify(samples));
  leaving.abort();
  silent.forEach((socket) => socket.destroy());
} catch (error) {
  failures.push(error.message);
} finally {
  isOver = true;
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) continue;
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  api.stop();
  console.log(failures.length ? `RED: ${[...new Set(failures)].join(' · ')}` : 'ALL WITHIN THE LIMITS');
  process.exit(failures.length ? 1 : 0);
}
