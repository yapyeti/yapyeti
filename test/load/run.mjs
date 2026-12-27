// Prepares the bench, runs the scenarios and writes the report. Runs in the `runner` container of compose.yaml:
//   node test/load/run.mjs [--profile short|long] [--only <text,text>] [--rounds <n>]
//   node test/load/run.mjs --soak <minutes>      only the long run, which watches the process
// LOAD_SITE says whose limits apply: limits/<site>.json, over the ones of limits/common.json.
// Exit code 0 when every measure is within its limits, 1 when one is not, 2 when the bench itself failed.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import pg from 'pg';

import { contributions, describeExtra, runExtra, UNFINISHED } from './lib/extra.mjs';
import { describeFailedSends, failedSends } from './lib/failed-sends.mjs';
import { forgetOlder } from './lib/older.mjs';
import { assertBenchTarget, assertSameServer } from './lib/target.mjs';
import { describeMachine, floors, growthPerHour, isBusy, isRed, judge, limitsOf, table, withoutLimit } from './lib/verdict.mjs';

const API = assertBenchTarget(process.env.API_URL ?? 'http://api:8080');
const BENCH = assertBenchTarget(process.env.BENCH_URL ?? 'http://api:18090');
const SINK = assertBenchTarget(process.env.SINK_URL ?? 'http://sink:8080');
assertSameServer(API, BENCH);
const KEY = process.env.LOAD_API_KEY;
const OUT = process.env.REPORT_PATH ?? '/report';
const HERE = new URL('.', import.meta.url);
const EXTRA = process.env.EXTRA_PATH ?? '/extra';

const { values: args } = parseArgs({
  options: {
    profile: { type: 'string', default: 'short' },
    soak: { type: 'string', default: '0' },
    only: { type: 'string', default: '' },
    rounds: { type: 'string', default: '3' },
  },
});
const isLong = args.profile === 'long';
const soakMinutes = Number(args.soak);
// A mistake here would run less than what was asked for, and still be green.
if (!['short', 'long'].includes(args.profile)) throw new Error(`Unknown profile: ${args.profile}`);
if (!/^\d+$/.test(args.soak) || (process.argv.includes('--soak') && !soakMinutes)) throw new Error(`Wrong minutes: ${args.soak}`);
if (!/^[1-9]$/.test(args.rounds)) throw new Error(`Wrong rounds: ${args.rounds}`);
const REPORT = soakMinutes ? 'soak' : 'load';

const INSTANCES = 50;
const CHATS = 1_500;
const MB = 1024 * 1024;

const log = (message) => console.log(`[load] ${message}`);
const json = (path) => JSON.parse(readFileSync(new URL(path, HERE), 'utf8'));

/** Figures only compare with the ones of the same machine, so the site is never guessed. */
function siteLimits() {
  const site = process.env.LOAD_SITE ?? '';
  if (!/^[a-z0-9-]+$/.test(site) || site === 'common' || !existsSync(new URL(`limits/${site}.json`, HERE))) {
    throw new Error(`LOAD_SITE must be one of the files of test/load/limits, and it is "${site}"`);
  }
  const own = json(`limits/${site}.json`);
  return { limits: limitsOf(json('limits/common.json'), own), machine: own.machine };
}

async function call(method, path, body, key = KEY) {
  const answer = await fetch(`${API}/${path}`, {
    method,
    headers: { apikey: key, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${await answer.text()}`);
  return answer.json();
}
const stats = async () => (await fetch(`${BENCH}/stats`)).json();

async function until(what, isDone, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await isDone().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await sleep(500);
  }
}

async function createInstance(name, webhook) {
  const created = await call('POST', 'instance/create', {
    instanceName: name,
    integration: 'WHATSAPP-BAILEYS',
    qrcode: true,
    ...(webhook && { webhook: { url: `${SINK}/${webhook}/${name}`, events: ['SEND_MESSAGE'] } }),
  });
  await until(`${name} connected`, async () => (await call('GET', `instance/connectionState/${name}`)).instance.state === 'open');
  return { name, id: created.instance.instanceId, token: created.hash };
}

/** Messages with the shape the API stores, spread over the last 90 days. `prefix` makes the numbers of each owner. */
const seed = (db, { id, marker, prefix, chats, messages }) =>
  db.query(`
    WITH chat AS (SELECT n, '${prefix}' || lpad(n::text, 4, '0') || '@s.whatsapp.net' AS jid FROM generate_series(1, ${chats}) n),
    contacts AS (
      INSERT INTO "Contact" (id, "remoteJid", "pushName", "instanceId", "updatedAt")
      SELECT '${id}-c' || n, jid, '${marker} contact ' || n, '${id}', now() FROM chat RETURNING 1),
    chats AS (
      INSERT INTO "Chat" (id, "remoteJid", name, "instanceId", "updatedAt", "unreadMessages")
      SELECT '${id}-h' || n, jid, '${marker} chat ' || n, '${id}', now(), n % 5 FROM chat RETURNING 1)
    INSERT INTO "Message" (id, key, "pushName", "messageType", message, "contextInfo", source, "messageTimestamp", "instanceId", status)
    SELECT '${id}-m' || n,
      jsonb_build_object('id', upper(md5('${id}' || n)), 'fromMe', n % 3 = 0,
        'remoteJid', '${prefix}' || lpad((1 + n % ${chats})::text, 4, '0') || '@s.whatsapp.net'),
      '${marker} contact ' || (1 + n % ${chats}), 'conversation',
      jsonb_build_object('conversation', '${marker} ' || n || ' ' || repeat('lorem ipsum ', 1 + n % 20),
        'messageContextInfo', jsonb_build_object('messageSecret', md5(n::text))),
      '{}'::jsonb, 'android', extract(epoch FROM now())::int - (n::bigint * 7776000 / ${messages})::int, '${id}', 'DELIVERY_ACK'
    FROM generate_series(1, ${messages}) n`);

async function prepare(db) {
  log(`${INSTANCES + 3} instances`);
  const hooks = [...Array(5).fill('ok'), ...Array(5).fill('slow'), ...Array(5).fill('dead')];
  const names = Array.from({ length: INSTANCES }, (_, index) => `load-${String(index + 1).padStart(2, '0')}`);
  const instances = await Promise.all(names.map((name, index) => createInstance(name, hooks[index])));
  const [history, ...pair] = await Promise.all(['history', 'tenant-left', 'tenant-right'].map((name) => createInstance(name)));

  // The slow and the dead webhooks only are so in the scenarios that ask for it.
  await fetch(`${SINK}/release`, { method: 'POST' });

  // New instances start with the limits against bans, which would refuse the load. They have their own tests.
  await db.query('UPDATE "Instance" SET "sendLimits" = NULL');

  log('200,000 messages');
  const tenants = pair.map((tenant, index) => ({ ...tenant, marker: `marker-of-${index ? 'right' : 'left'}` }));
  await seed(db, { ...history, marker: 'history', prefix: '1555020', chats: CHATS, messages: 160_000 });
  for (const [index, tenant] of tenants.entries()) {
    await seed(db, { ...tenant, prefix: `155503${index}`, chats: 200, messages: 20_000 });
  }
  await db.query('VACUUM ANALYZE "Message", "Chat", "Contact"');
  return { instances, tenants, seeded: { ...history, chats: CHATS } };
}

/** Compiled code, caches and connections: the first hundreds of requests of a server are slower than the rest. */
const WARM_UP = [
  { file: 'send', name: 'warm-up-send', env: { INSTANCES: 50, RATE: 10 } },
  { file: 'reads', name: 'warm-up-reads' },
];
/**
 * Every scenario, in order. The ones that leave work pending go last. The sends stay below what one process can take,
 * between 30 and 40 per second on the machine of limits/server.json: beyond that, what is measured is the queue.
 */
const scenarios = ({ hasCalls }) => [
  { file: 'send', name: 'send-1', env: { INSTANCES: 1, RATE: 10 } },
  { file: 'send', name: 'send-10', env: { INSTANCES: 10, RATE: 15 } },
  { file: 'send', name: 'send-50', env: { INSTANCES: 50, RATE: 20 } },
  { file: 'reads', name: 'reads' },
  { file: 'isolation', name: 'isolation' },
  ...(hasCalls ? [{ file: 'calls', name: 'calls' }] : []),
  { file: 'limits', name: 'limits' },
  { file: 'webhooks', name: 'webhooks' },
];

async function k6(scenario, round, duration) {
  const out = `${OUT}/raw/${scenario.name}.${round}.json`;
  const env = { ...scenario.env, DURATION: duration, OUT: out, PLAN: `${OUT}/raw/plan.json`, API_URL: API, BENCH_URL: BENCH, SINK_URL: SINK };
  const flags = Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]);
  const child = spawn(
    'k6',
    // The key goes in the environment, out of the list of processes.
    ['run', '--quiet', '--log-format', 'raw', '--no-usage-report', '--include-system-env-vars', ...flags, new URL(`scenarios/${scenario.file}.js`, HERE).pathname],
    { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, LOAD_API_KEY: KEY } },
  );
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => (errors += chunk));
  const code = await new Promise((resolve) => child.on('close', resolve));
  // Also when there are none: the file of an older run would be taken for the one of this.
  const failed = failedSends(errors);
  writeFileSync(`${OUT}/raw/${scenario.name}.${round}.failed-sends.json`, JSON.stringify(failed, null, 2));
  if (failed.length) log(`${scenario.name} #${round}, answers of the failed sends: ${describeFailedSends(failed)}`);
  if (code !== 0) throw new Error(`k6 ended with ${code} in ${scenario.name}:\n${errors.slice(-4_000)}`);
  return JSON.parse(readFileSync(out, 'utf8'));
}

/** The same work every time: when it takes longer, the machine is busy with something else. */
function fixedWork() {
  const start = performance.now();
  createHash('sha512').update(Buffer.alloc(128 * MB)).digest();
  return Math.round(performance.now() - start);
}

/** Microseconds that this container, where k6 runs, has waited for a free processor. */
function waited() {
  const pressure = '/sys/fs/cgroup/cpu.pressure';
  return existsSync(pressure) ? Number(/^some .*total=(\d+)/.exec(readFileSync(pressure, 'utf8'))?.[1]) : NaN;
}

/** Of the texts that the API accepted, the ones that did not reach WhatsApp. It can answer before the last ones leave. */
async function neverSent(accepted, before) {
  // After a crash the count starts again: that is red anyway.
  const arrived = async () => (await stats()).delivered - before.delivered;
  await until('the texts at WhatsApp', async () => (await arrived()) >= accepted, 10_000).catch(() => undefined);
  return Math.max(0, accepted - (await arrived()));
}

/** Runs a scenario and adds what happened to the process meanwhile. */
async function play(scenario, round, duration, add) {
  const before = await stats();
  const { accepted, ...measured } = await k6(scenario, round, duration);
  // A crash restarts the container. Only once: reading the pauses of the server forgets them.
  let after;
  await until('the API after the scenario', async () => !!(after = await stats()).at);
  for (const [check, value] of Object.entries(measured)) add(check, value);
  if (['send-50', 'reads', 'limits', 'webhooks'].includes(scenario.name)) {
    add(`${scenario.name}: longest pause of the server`, after.loopMaxMs);
  }
  if (scenario.name === 'send-50') {
    add('send, 50 instances: processor per send', (after.cpuMicros - before.cpuMicros) / 1_000 / (scenario.env.RATE * parseInt(duration)));
  }
  if (scenario.name === 'limits') add('large bodies: memory gained', Math.max(0, after.rssPeak - before.rss) / MB);
  if (accepted !== undefined) add(`${scenario.file}: accepted and never sent`, await neverSent(accepted, before));
  add('crashes of the server', after.uptimeSeconds < before.uptimeSeconds ? 1 : 0);
  log(`${scenario.name} #${round}: ${Object.entries(measured).map(([check, value]) => `${check} ${Math.round(value * 10) / 10}`).join(' | ')}`);
}

const redisClients = () =>
  new Promise((resolve, reject) => {
    const socket = net.connect(6379, process.env.REDIS_HOST ?? 'redis', () => socket.write('INFO clients\r\nQUIT\r\n'));
    let text = '';
    socket.on('data', (chunk) => (text += chunk)).on('error', reject);
    socket.on('close', () => resolve(Number(/connected_clients:(\d+)/.exec(text)?.[1]) - 1));
  });
const databaseConnections = async (db) => {
  const query = `SELECT count(*)::int AS n FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()`;
  return (await db.query(query)).rows[0].n;
};

async function soak(db, add) {
  log(`soak, ${soakMinutes} minutes`);
  const before = await stats();
  const samples = [];
  let missed = 0;
  let longestPause = 0;
  let isOver = false;
  const watch = (async () => {
    while (!isOver) {
      try {
        const { at, rss, heapUsed, descriptors, handles, uptimeSeconds, loopMaxMs } = await stats();
        longestPause = Math.max(longestPause, loopMaxMs);
        const connections = { database: await databaseConnections(db), redis: await redisClients() };
        samples.push({ at, rss, heapUsed, descriptors, handles, uptimeSeconds, ...connections });
      } catch {
        missed++;
      }
      await sleep(15_000);
    }
  })();
  const { accepted, ...measured } = await k6({ file: 'soak', name: 'soak' }, 1, `${soakMinutes}m`).finally(() => (isOver = true));
  await watch;
  writeFileSync(`${OUT}/raw/soak-samples.json`, JSON.stringify(samples));

  // The first sixth warms up: caches, compiled code and connections.
  const steady = samples.slice(Math.ceil(samples.length / 6));
  const window = (soakMinutes * 60_000) / 12;
  const lowest = (field) => floors(steady.map((sample) => [sample.at, sample[field]]), window);
  const growth = (field) => growthPerHour(lowest(field));
  // Between the calmest moments of the first window and of the last one: there is always some connection coming or going.
  const gained = (field) => lowest(field).at(-1)[1] - lowest(field)[0][1];
  for (const [check, value] of Object.entries(measured)) add(check, value);
  add('soak: memory in use, growth per hour', growth('heapUsed') / MB);
  add('soak: memory of the process, growth per hour', growth('rss') / MB);
  add('soak: descriptors gained', gained('descriptors'));
  add('soak: most connections to the database', Math.max(...samples.map(({ database }) => database)));
  add('soak: redis connections gained', gained('redis'));
  add('soak: accepted and never sent', await neverSent(accepted, before));
  add('soak: longest pause of the server', longestPause);
  add('soak: moments without an answer about the process', missed);
  add('crashes of the server', samples.some((sample, index) => index && sample.uptimeSeconds < samples[index - 1].uptimeSeconds) ? 1 : 0);
}

/**
 * Scenarios that live outside the repository, in the folder EXTRA_SCENARIOS. Each `.mjs` file exports by default
 * `{ name, limits, known, run(tools) }`, with the same meaning as the files of limits and known-failures.json. The ones with
 * `onlyLong` wait for the long profile, and the ones with `needsCalls` for a branch with simulated calls. A crash of the
 * server counts as in the other scenarios, unless it says `countsCrashes`: it expects one, and looks at them itself.
 * They only add: with a limit or a known failure for a check of the repository, or of another one, the load does not start.
 */
async function extraScenarios() {
  const files = existsSync(EXTRA) ? readdirSync(EXTRA).filter((file) => file.endsWith('.mjs')).sort() : [];
  return Promise.all(files.map(async (file) => (await import(`${EXTRA}/${file}`)).default));
}

async function playExtra(scenario, tools, shared) {
  const { name, countsCrashes } = scenario;
  const before = await stats();
  await runExtra(scenario, tools, log, shared);
  let after;
  await until('the API after the scenario', async () => !!(after = await stats()).at, 180_000);
  if (!countsCrashes) tools.add('crashes of the server', after.uptimeSeconds < before.uptimeSeconds ? 1 : 0);
  log(`${name}: ${Math.round((after.at - before.at) / 1000)} s`);
}

async function main() {
  mkdirSync(`${OUT}/raw`, { recursive: true });
  forgetOlder(`${OUT}/raw`, REPORT);
  // Before anything else: a load that nothing judges is not worth waiting for.
  const { limits: shared, machine: reference } = siteLimits();
  const allExtra = await extraScenarios();
  // Also the ones that this run leaves out.
  contributions(shared, allExtra);
  // This runs as root, and whoever started the gate has to be able to delete it.
  chmodSync(`${OUT}/raw`, 0o777);
  const bench = await (await fetch(`${BENCH}/bench`)).json().catch(() => ({}));
  if (bench.bench !== true || bench.port !== new URL(API).port) throw new Error('This server is not the bench');

  const connectionString = process.env.DATABASE_CONNECTION_URI;
  // It is filled and its limits are changed: only the one of the bench.
  if (new URL(connectionString).hostname !== 'pg') throw new Error('This database is not the one of the bench');
  // `pg` ignores the schema of the address.
  const db = new pg.Client({ connectionString, options: `-c search_path=${new URL(connectionString).searchParams.get('schema')}` });
  await db.connect();
  const born = (await stats()).uptimeSeconds - performance.now() / 1_000;
  const plan = await prepare(db);
  writeFileSync(`${OUT}/raw/plan.json`, JSON.stringify(plan));

  const rounds = {};
  const add = (check, value) => (rounds[check] ??= []).push(value);
  // What was measured with the machine quiet. A time only counts from there, if there is enough.
  const calm = {};
  const isChosen = ({ name }) => !soakMinutes && args.only.split(',').some((text) => name.includes(text));
  const chosen = scenarios({ hasCalls: bench.calls }).filter(isChosen);
  const extra = allExtra.filter(isChosen);
  // A name with a mistake would choose nothing, and nothing is always within its limits.
  if (!soakMinutes && !chosen.length && !extra.length) throw new Error(`No scenario is called ${args.only}`);
  const canPlay = ({ onlyLong, needsCalls }) => (isLong || !onlyLong || args.only) && (bench.calls || !needsCalls);
  // Whole rounds, one after another: a bad moment of the machine then falls on one round of each scenario. The rounds
  // with a busy machine are repeated, twice at most.
  const machines = [];
  const planned = soakMinutes ? 0 : Number(args.rounds);
  const quiet = () => machines.filter((machine) => !isBusy(machine, reference)).length;
  if (chosen.length) for (const scenario of WARM_UP) await k6(scenario, 0, '20s');
  // It could also have died while it was being filled.
  const { uptimeSeconds } = await stats();
  add('crashes of the server', uptimeSeconds - performance.now() / 1_000 < born - 1 ? 1 : 0);
  /** What the machine was doing during a round. Inside a virtual machine, only the fixed work notices a busy computer around it. */
  const watched = async (work) => {
    const before = fixedWork();
    const [start, waitedBefore] = [performance.now(), waited()];
    await work();
    const waitedPercent = Math.round((waited() - waitedBefore) / 10 / (performance.now() - start));
    machines.push({ fixedWorkMs: Math.max(before, fixedWork()), waitedPercent });
  };
  for (let round = 1; round <= planned || (chosen.length && quiet() < planned && round <= planned + 2); round++) {
    const done = Object.fromEntries(Object.entries(rounds).map(([check, values]) => [check, values.length]));
    await watched(async () => {
      for (const scenario of chosen) await play(scenario, round, isLong ? '60s' : '15s', add);
    });
    if (isBusy(machines.at(-1), reference)) continue;
    for (const [check, values] of Object.entries(rounds)) (calm[check] ??= []).push(...values.slice(done[check] ?? 0));
  }
  if (soakMinutes) await watched(() => soak(db, add));
  const tools = { add, bench, call, createInstance, db, plan, seed, stats, until, API, BENCH, SINK, KEY };
  if (!soakMinutes) add(UNFINISHED, 0);
  for (const scenario of extra.filter(canPlay)) await playExtra(scenario, tools, shared);
  await db.end();

  const added = contributions(shared, extra.filter(canPlay));
  const known = { ...json('known-failures.json').load, ...added.known };
  const limits = { ...shared, ...added.limits };
  // Of a part of the load, or of the soak, only what was measured.
  const isPart = soakMinutes || args.only;
  const applies = (check) => check in rounds || check in added.limits || (check.startsWith('soak') ? !!soakMinutes : !isPart);
  const mine = Object.fromEntries(Object.entries(limits).filter(([check]) => applies(check)));
  const skipped = Object.keys(mine).filter((check) => check.startsWith('calls') && !bench.calls);
  for (const check of skipped) delete mine[check];
  const rows = [
    ...judge(mine, rounds, known, calm),
    ...skipped.map((check) => ({ check, status: 'skipped' })),
    ...extra.filter((scenario) => !canPlay(scenario)).map(({ name }) => ({ check: name, status: 'skipped' })),
    ...withoutLimit(limits, rounds),
  ];
  if (!rows.length) throw new Error('Nothing was measured');
  const partial = args.only && 'Only a part of the load was run: this does not say that the branch passes.';
  const outside = describeExtra(extra.filter(canPlay));
  const report = [...(partial ? [partial] : []), table(rows), ...(outside ? [outside] : []), ...(machines.length ? [describeMachine(machines, reference)] : [])].join('\n\n') + '\n';
  writeFileSync(`${OUT}/${REPORT}.json`, JSON.stringify({ site: process.env.LOAD_SITE, profile: args.profile, soakMinutes, machines, rounds, rows }, null, 2));
  writeFileSync(`${OUT}/${REPORT}.md`, report);
  console.log(report);
  process.exitCode = isRed(rows) ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
