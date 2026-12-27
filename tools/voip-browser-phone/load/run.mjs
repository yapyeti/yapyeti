// The phone under load, with everything real except WhatsApp: k6 plays the pages, and YapYeti runs on the simulated WhatsApp
// of test/support. Ends with 1 if a limit is passed, here or in load.js.
//
//   npm run build && node tools/voip-browser-phone/load/run.mjs
//
// It needs k6 (or its path in K6_PATH) and an empty PostgreSQL in DATABASE_CONNECTION_URI. DURATION is `10m` unless it says
// another one, in minutes or seconds. Nothing reaches WhatsApp or the internet. The logs go to load/.out.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { memoryMbOf } from '../../../test/support/memory-of.mjs';
import { userLine } from '../users.mjs';

// The container has 384 MB, and the four passwords that are checked at once take 128. What the process
// takes goes up and down as Node cleans, so what grows is measured in what is still in use, from the first minute on.
const MAX_PHONE_MB = 300;
const MAX_GROWTH_MB = 3;
const SAMPLE_MS = 2_000;
const CLEAN_MS = 5_000;
const RING_EVERY_MS = 4_000;
const LONGEST_CALL_MS = 30_000; // here they take some seconds. YapYeti would end a forgotten one, and hide it

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../../..');
const OUT = join(HERE, '.out');
const API_PORT = Number(process.env.LOAD_API_PORT ?? 38717);
const [WHATSAPP_PORT, VOIP_PORT, PORT, CONNECTOR_PORT] = [1, 2, 3, 4].map((i) => API_PORT + i);
const API = `http://127.0.0.1:${API_PORT}`;
const DURATION = process.env.DURATION ?? '10m';
const [GLOBAL_KEY, TOKEN, PASSWORD] = Array.from({ length: 3 }, () => randomBytes(16).toString('hex'));

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const children = [];

function run(name, command, args, env) {
  const child = spawn(command, args, { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (child.log += chunk));
  child.on('error', (error) => (child.log += error));
  child.on('exit', () => writeFileSync(join(OUT, `${name}.log`), child.log));
  children.push(child);
  return child;
}
async function until(what, test, ms) {
  const deadline = Date.now() + ms;
  while (!(await Promise.resolve(test()).catch(() => false))) {
    if (Date.now() > deadline) throw new Error(`It did not happen in ${ms} ms: ${what}\n${children.at(-1)?.log.slice(-2_000)}`);
    await sleep(100);
  }
}
async function ask(url, body, key) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(key && { apikey: key }) },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}
const api = (path, body, key = GLOBAL_KEY) => ask(`${API}/${path}`, body, key);
const whatsapp = (path, body) => ask(`http://127.0.0.1:${VOIP_PORT}/${path}`, body);

// ---- the other side of the calls

let isOver = false;
const startedAts = new Map();
const tooLong = new Set();
const wereActive = new Set();
/** What it does with a call depends on the last digit of its number: 7 hangs up, and 8 declines. */
async function answerCalls() {
  const seen = new Set();
  while (!isOver) {
    for (const { id, direction, peer, status } of await whatsapp('calls')) {
      if (!startedAts.has(id)) startedAts.set(id, Date.now());
      if (status !== 'ended' && Date.now() - startedAts.get(id) > LONGEST_CALL_MS) tooLong.add(id);
      if (status === 'active') wereActive.add(id);
      if (seen.has(id) || status === 'ended' || (direction === 'incoming' && status !== 'active')) continue;
      seen.add(id);
      void (async () => {
        const digit = /(\d)@/.exec(peer)?.[1];
        if (direction === 'outgoing') {
          await whatsapp('alert', { id });
          await sleep(300);
          if (digit === '8') return whatsapp('reject', { id });
          await whatsapp('answer', { id });
        }
        await whatsapp('speak', { id, hz: 1_000, ms: 10_000 });
        if (digit !== '7') return;
        await sleep(1_500);
        await whatsapp('hangup', { id });
      })().catch((error) => failures.push(`the other side: ${error.message}`));
    }
    await sleep(100);
  }
}
async function ring() {
  for (let i = 0; !isOver; i++) {
    const id = `IN${Date.now()}`; // load.js measures from there how long it takes to ring
    await whatsapp('ring', { manager: 0, id, from: `1555010${1_000 + (i % 500)}@s.whatsapp.net` });
    await sleep(RING_EVERY_MS);
  }
}

// ---- what is measured

const failures = [];
const samples = [];
const megabytes = (child) => memoryMbOf(child.pid);
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const limit = (name, value, isRight) => {
  console.log(`${isRight ? 'ok ' : 'RED'} ${name}: ${value}`);
  if (!isRight) failures.push(name);
};

try {
  const env = {
    ...process.env,
    NODE_ENV: 'PROD',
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
    LOG_LEVEL: 'ERROR,WARN',
    LOG_BAILEYS: 'silent',
    SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
    SIMULATED_VOIP_PORT: String(VOIP_PORT),
  };
  execFileSync('npm', ['run', 'db:deploy'], { cwd: REPO, env, stdio: 'pipe' });
  const hooks = ['whatsapp', 'voip'].flatMap((name) => ['--import', `./test/support/simulated-${name}.mjs`]);
  const server = run('api', process.execPath, [...hooks, 'dist/main.js'], env);
  await until('the API starts', async () => (await fetch(`${API}/`)).ok, 90_000);
  const { hash: key } = await api('instance/create', { instanceName: 'support', integration: 'WHATSAPP-BAILEYS', qrcode: true });
  await until('WhatsApp connects', async () => (await api('voip/status/support', {}, key)).connected, 30_000);
  const connector = { url: `ws://127.0.0.1:${CONNECTOR_PORT}/call`, token: TOKEN, sharePeer: true };
  await api('voip/settings/support', { connector }, key);
  const many = 10_000;
  await api('voip/settings/support', {
    limits: { allowedDestinations: ['1555*'], maxConcurrentCalls: 10, maxCallsPerDay: many, maxAnswersPerDay: many, maxAnswersPerCaller: many },
  });
  // Each person has ten pages at most, and load.js has five times ten that wait, and five that call.
  const users = ['answers', ...[0, 1, 2, 3, 4].flatMap((i) => [`waits${i}`, `calls${i}`])];
  // k6 numbers its virtual users as it likes among all the scenarios, which are fewer than a hundred.
  for (let i = 1; i <= 100; i++) users.push(`enters${i}`);
  const phone = run('phone', process.execPath, ['--expose-gc', '--import', join(HERE, 'live.mjs'), join(HERE, '../phone.mjs')], {
    PATH: process.env.PATH,
    YAPYETI_URL: API,
    INSTANCE: 'support',
    INSTANCE_KEY: key,
    CONNECTOR_TOKEN: TOKEN,
    PHONE_USERS: (await Promise.all(users.map((name) => userLine(name, PASSWORD)))).join(','),
    CALLS_PER_MINUTE: '1000', // here they call without a pause
    PORT: String(PORT),
    CONNECTOR_PORT: String(CONNECTOR_PORT),
  });
  await until('the phone starts', () => phone.log.includes('connector on port'), 20_000);

  const others = [answerCalls(), ring()].map((all) => all.catch((error) => failures.push(error.message)));
  const startedAt = Date.now();
  const sampling = setInterval(() => {
    if (phone.exitCode === null) samples.push({ at: Date.now() - startedAt, phone: megabytes(phone), api: megabytes(server) });
  }, SAMPLE_MS);
  const cleaning = setInterval(() => phone.kill('SIGUSR2'), CLEAN_MS);
  const k6 = run('k6', process.env.K6_PATH ?? 'k6', ['run', '--no-usage-report', '--quiet', join(HERE, 'load.js')], {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PAGE: `http://localhost:${PORT}`,
    PASSWORD,
    DURATION,
  });
  const [status] = await once(k6, 'close');
  clearInterval(sampling);
  clearInterval(cleaning);
  isOver = true;
  await Promise.all(others);
  console.log(k6.log);
  limit('the limits of k6', `ended with ${status}`, status === 0);

  limit('the phone is still there', phone.exitCode ?? 'yes', phone.exitCode === null);
  // YapYeti has three seconds to end a call when it is asked, and then the API is asked too.
  await sleep(8_000);
  const all = await whatsapp('calls');
  const open = all.filter(({ status: state }) => state !== 'ended');
  limit(`calls left open, of ${all.length}`, open.length, open.length === 0 && all.length > 0);
  limit('calls that lasted more than they should', tooLong.size, tooLong.size === 0);
  const mute = all.filter(({ id, heardBytes }) => wereActive.has(id) && !heardBytes).length;
  limit(`calls where WhatsApp heard nothing, of ${wereActive.size}`, mute, wereActive.size > 0 && mute <= wereActive.size / 100);
  const strangers = all.filter(({ peer }) => !/^1555010\d{4}(:\d+)?@/.test(peer)).length;
  limit('calls to numbers that are not allowed', strangers, strangers === 0);
  const { calls } = await api('voip/status/support', {}, key);
  const held = calls.filter(({ endedAt, status: state }) => !endedAt && state !== 'ringing');
  limit('calls that YapYeti takes for open', held.length, held.length === 0);

  const live = [...phone.log.matchAll(/^live memory: ([\d.]+)$/gm)].map(([, megabytesInUse]) => Number(megabytesInUse));
  const minute = Math.max(2, Math.min(60_000 / CLEAN_MS, Math.floor(live.length / 4)));
  const [first, last] = [median(live.slice(minute, minute * 2)), median(live.slice(-minute - 1, -1))];
  const most = Math.max(...samples.map((one) => one.phone));
  limit('the most memory of the phone, in MB', most.toFixed(0), most < MAX_PHONE_MB);
  const growth = `${(last - first).toFixed(1)}, from ${first.toFixed(1)} to ${last.toFixed(1)}`;
  limit('what its memory in use grew, in MB', growth, last - first < MAX_GROWTH_MB);
  console.log(`    memory of YapYeti, where the simulated WhatsApp keeps every call: ${samples[0].api.toFixed(0)} to ${samples.at(-1).api.toFixed(0)} MB`);
  const secrets = [key, GLOBAL_KEY, TOKEN, PASSWORD].filter((secret) => phone.log.includes(secret)).length;
  limit('keys and numbers in the log of the phone', secrets, secrets === 0 && !/1555\d{7}/.test(phone.log));
  writeFileSync(join(OUT, 'memory.json'), JSON.stringify({ samples, live }));
} catch (error) {
  failures.push(error.message);
} finally {
  isOver = true;
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) continue;
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  console.log(failures.length ? `RED: ${[...new Set(failures)].join(' · ')}` : 'ALL WITHIN THE LIMITS');
  process.exit(failures.length ? 1 : 0);
}
