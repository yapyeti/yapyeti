// The whole path, with everything real except WhatsApp and Retell: a call placed on the API of YapYeti goes through
// the connector and Asterisk, rings a SIP phone, and a tone is measured at both ends. Then that phone hands the call over
// to another one, through a simulated SIP provider. Then the same as at first with the Retell route.
//
//   npm run build && node tools/voip-asterisk-connector/e2e/run.mjs
//
// It needs Docker, and an empty PostgreSQL and Redis in DATABASE_CONNECTION_URI and CACHE_REDIS_URI.
// DOCKER_COMPOSE replaces the `docker compose` command. The containers are removed at the end.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { measure, samples, tone, wav } from './tones.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = dirname(HERE);
const REPO = join(PROJECT, '../..');
const OUT = join(HERE, '.out');
const PORT = Number(process.env.E2E_API_PORT ?? 38517);
const CONTROL_PORT = PORT + 1;
const API = `http://127.0.0.1:${PORT}`;
const NUMBER = '15550100000';
const TAKES_OVER = '15550100005'; // the phone behind the simulated provider
const NOT_IN_THE_PBX = '15550100006'; // YapYeti lets it take calls, and TRUNK_ALLOWED does not
const API_KEY = randomBytes(16).toString('hex');
const BYTES_PER_MS = 32; // s16le, 16 kHz, mono
const WAV_HEADER_BYTES = 44;
const CUSHION_MS = 120; // silence that the connector adds each time the voice runs dry
const FREEZE_REACH_MS = 1_300; // a silence comes later than its freeze: a second of queue, and what the clocks are off
// What can be missing outside the freezes. The most seen with a good connector was 20 ms, on a machine frozen 12 % of the time.
const MAX_MISSING_MS = 100;
const MAX_FROZEN_SHARE = 0.3; // over this, the freezes would explain anything

const settings = {
  ...process.env,
  COMPOSE_PROJECT_NAME: 'yapyeti-voip-e2e',
  CONNECTOR_TOKEN: randomBytes(24).toString('hex'),
  ASTERISK_PASSWORD: randomBytes(24).toString('hex'),
  EXTENSION_PASSWORD: randomBytes(24).toString('hex'),
  SIP_PUBLIC_ADDRESS: '',
  RETELL_API_KEY: 'key_e2e-only-0123456789',
  RETELL_AGENT_ID: 'agent_e2e',
};
for (const name of ['TRUNK_HOST', 'TRUNK_USER', 'TRUNK_PASSWORD', 'TRUNK_CALLER_ID', 'TRUNK_ALLOWED'])
  settings[name] = '';

function compose(args, env = {}) {
  const [command, ...rest] = (process.env.DOCKER_COMPOSE ?? 'docker compose').split(' ');
  const files = ['-f', join(PROJECT, 'docker-compose.yaml'), '-f', join(HERE, 'docker-compose.yaml')];
  return execFileSync(command, [...rest, '--project-directory', PROJECT, ...files, ...args], {
    env: { ...settings, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1_024 * 1_024,
  });
}
const asterisk = (command) => compose(['exec', '-T', 'asterisk', 'asterisk', '-rx', command]).toString();

/** With all its modules: a phone that registers before is forgotten. */
const asteriskReady = () =>
  until('Asterisk ready', () => {
    try {
      return /fully booted/i.test(asterisk('core waitfullybooted'));
    } catch {
      return false; // there is no console yet
    }
  });

const failures = [];
const notJudged = [];
function check(what, passed, detail = '') {
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${what}${detail && ` · ${detail}`}`);
  if (!passed) failures.push(what);
}

async function until(what, test, seconds = 30) {
  for (const deadline = Date.now() + seconds * 1_000; Date.now() < deadline; await sleep(250)) {
    const result = await test();
    if (result) return result;
  }
  throw new Error(`Timed out: ${what}`);
}

async function api(method, path, body) {
  const response = await fetch(`${API}/${path}`, {
    method,
    headers: { apikey: API_KEY, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return response.json();
}

function startApi() {
  const env = {
    ...process.env,
    DATABASE_PROVIDER: 'postgresql',
    DATABASE_SAVE_DATA_INSTANCE: 'true',
    CACHE_REDIS_ENABLED: 'true',
    CACHE_REDIS_PREFIX_KEY: 'voip-e2e',
    CACHE_LOCAL_ENABLED: 'false',
    AUTHENTICATION_API_KEY: API_KEY,
    SERVER_TYPE: 'http',
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    TELEMETRY_ENABLED: 'false',
    LOG_LEVEL: 'ERROR,WARN',
    LOG_BAILEYS: 'silent',
    VOIP_ENABLED: 'true',
    VOIP_BRIDGE_URL: 'ws://127.0.0.1:8097/call',
    VOIP_BRIDGE_TOKEN: settings.CONNECTOR_TOKEN,
    SIMULATED_WHATSAPP_PORT: String(CONTROL_PORT),
    SIMULATED_CALL_DIR: OUT,
  };
  execFileSync('npm', ['run', 'db:deploy'], { cwd: REPO, env, stdio: ['ignore', 'ignore', 'inherit'] });
  const preloads = ['./test/support/simulated-whatsapp.mjs', join(HERE, 'simulated-voice-call.mjs')];
  const args = [...preloads.flatMap((file) => ['--import', file]), 'dist/main.js'];
  return spawn(process.execPath, args, { cwd: REPO, env, stdio: ['ignore', 'ignore', 'inherit'] });
}

let sharesNumber = false;

async function connectInstance() {
  await until(
    'the API',
    () =>
      fetch(API).then(
        (response) => response.ok,
        () => false,
      ),
    60,
  );
  await api('POST', 'instance/create', { instanceName: 'e2e', integration: 'WHATSAPP-BAILEYS', qrcode: true });
  await until(
    'the instance',
    async () => (await api('GET', 'instance/connectionState/e2e')).instance?.state === 'open',
  );
  // Newer versions call nobody until the operator says who. Older ones have no limits and refuse the request.
  const { statusCode } = await api('POST', 'voip/settings/e2e', {
    limits: {
      allowedDestinations: [NUMBER],
      transferDestinations: [TAKES_OVER, NOT_IN_THE_PBX].map((number) => ({ type: 'phone', number })),
      maxTransfersPerCaller: 20,
    },
    connector: { sharePeer: true },
  });
  sharesNumber = !statusCode;
}

let calls = 0;
const place = async (options) => {
  calls += 1;
  return (await api('POST', 'voip/place/e2e', { number: NUMBER, bridge: true, ...options })).callId;
};
const status = (callId) => api('POST', 'voip/status/e2e', { callId });
const noCallsLeft = () =>
  until('Asterisk without calls', () => /^0 active channels/m.test(asterisk('core show channels count')));

/** What a phone recorded, after the first `from` bytes: all its calls go to the same file. */
function heardBy(service, from = 0) {
  const read = (file) => compose(['exec', '-T', service, 'cat', file]);
  const clock = read('/tmp/clock').toString().trim().split('\n');
  const inCall = (line) => line.split(' ').map(Number);
  return {
    pcm: samples(read('/tmp/heard.wav')).subarray(from),
    clock: clock.map(inCall).map(([time, bytes]) => [time, bytes - WAV_HEADER_BYTES - from]),
  };
}

/** What the person of a simulated WhatsApp call heard. */
const heardInWhatsApp = (call) => ({
  pcm: readFileSync(join(OUT, `whatsapp-${call}.pcm`)),
  clock: JSON.parse(readFileSync(join(OUT, `whatsapp-${call}.json`))).clock,
});

const freezes = () =>
  [...readFileSync(join(OUT, 'freezes.log'), 'utf8').matchAll(/^(\S+) frozen (\d+) ms$/gm)].map(([, time, ms]) => ({
    from: Date.parse(time) - ms,
    to: Date.parse(time),
    ms: Number(ms),
  }));

/** How much of the silences the machine explains. Each freeze counts once, for the silences that it can reach. */
function frozenPart(gaps, when) {
  const left = freezes();
  let explainedMs = 0;
  for (const [from, to] of gaps) {
    const near = left.filter((freeze) => freeze.to >= when(from) - FREEZE_REACH_MS && freeze.from <= when(to));
    let missingMs = (to - from) / BYTES_PER_MS;
    if (near.length) missingMs -= Math.min(missingMs, CUSHION_MS);
    for (const freeze of near) {
      const ms = Math.min(freeze.ms, missingMs);
      freeze.ms -= ms;
      missingMs -= ms;
    }
    if (near.length) explainedMs += (to - from) / BYTES_PER_MS - missingMs;
  }
  return Math.round(explainedMs);
}

/**
 * The right tone is heard, and what is missing outside the freezes of the machine is a failure. That the connector loses
 * no byte is proved in test/unit/voip-asterisk-connector.test.ts, with a clock that no freeze can change. `waitingMs` is what YapYeti still had to play when the call was hung up.
 */
function checkVoice(who, { pcm, clock }, hz, otherHz, minimumMs, waitingMs = 0) {
  const { gaps, span, ...voice } = measure(pcm, hz, otherHz);
  const when = (byte) => (clock.find(([, bytes]) => bytes >= byte) ?? clock.at(-1))[0];
  const [from, to] = span.map(when);
  const inCall = freezes().filter((freeze) => freeze.to >= from && freeze.from <= to);
  const frozenMs = inCall.reduce((sum, { ms }) => sum + ms, 0);
  const outsideMs = voice.missingMs - frozenPart(gaps, when);
  const frozenShare = Number((frozenMs / (to - from)).toFixed(2));
  const detail = JSON.stringify({ ...voice, outsideMs, waitingMs, frozenMs, frozenShare });
  const what = `${who} hears the other side`;
  if (frozenShare > MAX_FROZEN_SHARE) {
    console.log(`----  ${what} · not judged, the machine froze too much · ${detail}`);
    notJudged.push(what);
    return;
  }
  const lasted = voice.heardMs + voice.missingMs + waitingMs >= minimumMs;
  check(what, lasted && outsideMs <= MAX_MISSING_MS && voice.otherLevel < 0.1, detail);
}

const pressKeys = (service, keys) => compose(['exec', '-T', service, 'sh', '-c', `printf '${keys}' > /tmp/keys`]);
const phoneKeys = (keys) => pressKeys('phone', keys);
const ringing = () =>
  until('the phone ringing', () => /PJSIP\/100-\S+!.*!Ringing!/.test(asterisk('core show channels concise')));

async function phoneAnswers(options) {
  const callId = await place(options);
  await ringing();
  check('the phone rings', true);
  await sleep(2_000);
  phoneKeys('a\\n200\\n');
  return callId;
}

async function phoneCall() {
  const callId = await phoneAnswers();
  await sleep(10_000);
  await api('POST', 'voip/hangup/e2e', { callId });
  const { bridge } = await status(callId);
  await noCallsLeft();
  await sleep(500);
  checkVoice('the phone', heardBy('phone'), 440, 1_000, 9_000);
  const heard = heardInWhatsApp(1);
  const waitingMs = Math.max(0, (bridge.receivedBytes - heard.pcm.length) / BYTES_PER_MS);
  checkVoice('WhatsApp', heard, 1_000, 440, 9_000, waitingMs);
  const { heardMs } = measure(heard.pcm, 425, 1_000);
  check('WhatsApp hears the ringing before', heardMs >= 800, `${heardMs} ms`);
}

// To the stand-in for Retell, which picks up at once.
const REDIRECT = 'sip:PJSIP%%2Fretell%%2Fsip%%3Amoved%%40retell-sip@asterisk';

/** A phone that answers with a redirect must not make Asterisk call somebody else. */
async function phoneRedirects() {
  const callId = await place();
  await ringing();
  phoneKeys(`a\\n302\\n${REDIRECT}\\n`);
  await until('the end of the call', async () => (await status(callId)).status === 'ended', 10).catch(() => undefined);
  const invited = compose(['logs', 'retell-sip']).toString().includes('INVITE sip:');
  check('a redirect of the phone is not followed', !invited && (await status(callId)).status === 'ended');
  await noCallsLeft();
}

async function phoneHangsUp() {
  const callId = await phoneAnswers();
  await sleep(1_000);
  phoneKeys('h\\n');
  const ended = await until('the end of the call', async () => {
    const view = await status(callId);
    return view.status === 'ended' && view;
  });
  check('WhatsApp hangs up when the phone does', !!ended.bridge?.closed, ended.bridge?.closed);
  await noCallsLeft();
}

function closedByDefault() {
  const pjsua = 'timeout 5 pjsua --null-audio --log-level 3 --duration 2';
  const answer = `< /dev/zero 2>&1 | grep -ao 'DISCONNECTED.*reason=[^]]*' | head -1`;
  const script = `(${pjsua} --local-port 5070 --id sip:guest@asterisk sip:100@asterisk ${answer} | sed 's/^/stranger /') &
    (${pjsua} --local-port 5080 --config-file /tmp/phone.cfg --id sip:100@asterisk sip:15550100001@asterisk ${answer} | sed 's/^/phone /') &
    wait`;
  const answers = compose(['exec', '-T', 'phone', 'sh', '-c', script]).toString();
  check('a call without an account is refused', /stranger .*reason=401/.test(answers));
  check('the phone cannot dial outside', /phone .*reason=404/.test(answers));
  check(
    'no outside number is in the dialplan',
    !asterisk('dialplan show outbound').includes('Dial('),
    answers.trim().replace('\n', ' | '),
  );
}

const channel = (name, state = '\\w+') =>
  new RegExp(`^PJSIP/${name}-\\S+!.*!${state}!`, 'm').test(asterisk('core show channels concise'));

/** Asks YapYeti to hand the call over, and waits until the other phone rings or the transfer is over. */
async function transfer(callId, number) {
  const target = { type: 'phone', number };
  const answer = await api('POST', 'voip/transfer/e2e', { callId, target });
  if (answer.status !== 'accepted') throw new Error(`The transfer was refused: ${JSON.stringify(answer)}`);
}
const transferRings = () => until('the phone of the transfer ringing', () => channel('trunk', 'Ringing'), 10);
const transferEnds = (callId) =>
  until(
    'the end of the transfer',
    async () => {
      const { transfer: view } = await status(callId);
      return ['completed', 'failed'].includes(view?.status) && view;
    },
    45,
  );
const withTheAgent = async (callId) =>
  (await status(callId)).status === 'active' && channel('100', 'Up') && !channel('trunk');

/** Nobody takes the call, and the person goes on with the first phone. Asked again, somebody does. */
async function transferToPhone() {
  const callId = await phoneAnswers();
  const askedAt = Date.now();
  await transfer(callId, TAKES_OVER);
  await transferRings();
  check('the phone of a transfer rings', true);
  let view = await transferEnds(callId);
  const rangMs = Date.now() - askedAt;
  // Asterisk stops at 30 seconds. YapYeti would say the same at 40, by itself.
  const unanswered = view.status === 'failed' && view.reason === 'no_answer' && rangMs < 37_000;
  check('nobody answers it', unanswered, `${rangMs} ms · ${JSON.stringify(view)}`);
  await sleep(2_000);
  check('the person goes on with who was speaking', await withTheAgent(callId), asterisk('core show channels concise'));

  await transfer(callId, TAKES_OVER);
  await transferRings();
  await sleep(1_000);
  pressKeys('provider', 'a\\n200\\n');
  view = await transferEnds(callId);
  check('somebody answers it', view.status === 'completed', JSON.stringify(view));
  await sleep(10_000);
  const { status: state } = await status(callId);
  const joined = state === 'active' && channel('trunk', 'Up') && !channel('100');
  check(
    'the call goes on, and the first phone has left',
    joined,
    `${state} · ${asterisk('core show channels concise')}`,
  );
  pressKeys('provider', 'h\\n');
  const ended = await until('the end', async () => (await status(callId)).status === 'ended', 10).catch(() => false);
  check('WhatsApp hangs up when that phone does', ended);
  await noCallsLeft();
  await sleep(500);

  const { pcm, clock } = heardInWhatsApp(calls);
  // Around the change both tones are in the same window, so it is left out.
  const changed = measure(pcm, 2_200, 440).span[0];
  const [until1, from2] = [Math.max(0, changed - 1_280), changed + 1_280];
  checkVoice('WhatsApp, while it rings,', { pcm: pcm.subarray(0, until1), clock }, 1_000, 2_200, 30_000);
  const after = { pcm: pcm.subarray(from2), clock: clock.map(([time, bytes]) => [time, bytes - from2]) };
  checkVoice('WhatsApp, after the transfer,', after, 2_200, 1_000, 9_000);
  checkVoice('the phone that takes the call', heardBy('provider'), 440, 2_200, 9_000);
  checkVoice('the first phone, until it leaves,', heardBy('phone'), 440, 2_200, 30_000);
}

async function transferRefused() {
  const callId = await phoneAnswers();
  await transfer(callId, TAKES_OVER);
  await transferRings();
  pressKeys('provider', 'a\\n486\\n');
  let view = await transferEnds(callId);
  check('a busy phone is told as busy', view.reason === 'busy', JSON.stringify(view));
  await transfer(callId, NOT_IN_THE_PBX);
  view = await transferEnds(callId);
  check('a number out of TRUNK_ALLOWED is not dialled', view.reason === 'unavailable', JSON.stringify(view));
  await sleep(1_000);
  check('and the person goes on with who was speaking', await withTheAgent(callId));
  check('nor written in the log', !compose(['logs', 'asterisk']).includes(NOT_IN_THE_PBX));
  await api('POST', 'voip/hangup/e2e', { callId });
  await noCallsLeft();
}

/** The phone of a transfer answers with a redirect: only the numbers of the list may be called. */
async function transferRedirected() {
  const callId = await phoneAnswers();
  await transfer(callId, TAKES_OVER);
  await transferRings();
  pressKeys('provider', `a\\n302\\n${REDIRECT}\\n`);
  const view = await transferEnds(callId);
  const followed = compose(['logs', 'retell-sip']).toString().includes('INVITE sip:') || channel('retell');
  check(
    'a redirect of the phone of a transfer is not followed',
    view.status === 'failed' && !followed,
    JSON.stringify(view),
  );
  await api('POST', 'voip/hangup/e2e', { callId });
  await noCallsLeft();
}

/** The provider stops without closing anything: first with somebody on the line, and then before the call. */
async function providerDies() {
  const callId = await phoneAnswers();
  await transfer(callId, TAKES_OVER);
  await transferRings();
  pressKeys('provider', 'a\\n200\\n');
  await transferEnds(callId);
  compose(['pause', 'provider']);
  try {
    const ended = async () => (await status(callId)).status === 'ended';
    const gone = await until('the end', ended, 80).catch(() => false);
    check('a phone that went away without saying it is hung up', gone);
    if (!gone) await api('POST', 'voip/hangup/e2e', { callId });
    await noCallsLeft();

    const second = await phoneAnswers();
    const askedAt = Date.now();
    await transfer(second, TAKES_OVER);
    const view = await transferEnds(second);
    const detail = `${Date.now() - askedAt} ms · ${JSON.stringify(view)}`;
    check(
      'a provider that is down is not taken for a phone that nobody answers',
      view.reason === 'unavailable',
      detail,
    );
    await api('POST', 'voip/hangup/e2e', { callId: second });
  } finally {
    compose(['unpause', 'provider']);
  }
  await noCallsLeft();
}

/** The connector freezes, with its connections open, so nobody tells Asterisk that the call is over. */
async function connectorDies() {
  const maxDurationSeconds = 25;
  const lastMs = 3_000; // little enough for what Asterisk writes to fit in the connection that nobody reads
  const startedAt = Date.now();
  const callId = await phoneAnswers({ maxDurationSeconds });
  const askedAt = Date.now();
  await transfer(callId, TAKES_OVER);
  await transferRings();
  pressKeys('provider', 'a\\n200\\n');
  const view = await transferEnds(callId);
  const ringMs = Date.now() - askedAt;
  const endsAt = startedAt + maxDurationSeconds * 1_000;
  await sleep(endsAt - lastMs - Date.now());
  compose(['pause', 'connector']);
  try {
    const up = view.status === 'completed' && channel('trunk', 'Up');
    check('the phone is still on the call after the connector dies', up, `${endsAt - Date.now()} ms before its end`);
    const limitMs = endsAt + ringMs + 3_000 - Date.now();
    const gone = await until('the end', () => !channel('trunk'), limitMs / 1_000).catch(() => false);
    check('the phone is hung up in time without the connector', gone, `${Date.now() - startedAt} ms after the start`);
  } finally {
    compose(['unpause', 'connector']);
  }
  await noCallsLeft();
}

const forget = (limitMs) => {
  const script = readFileSync(join(HERE, 'forgetful-connector.mjs'), 'utf8');
  compose(['exec', '-d', 'connector', 'node', '--input-type=module', '-e', script, TAKES_OVER, String(limitMs)]);
};

/** The same with a connector that never hangs up and goes on listening: only the limit in the dialplan ends the call. */
async function limitOfAsterisk() {
  const limitMs = 10_000;
  forget(limitMs);
  await transferRings();
  pressKeys('provider', 'a\\n200\\n');
  await until('the phone on the line', () => channel('trunk', 'Up'), 10);
  const answeredAt = Date.now();
  await sleep(limitMs - 3_000);
  const before = channel('trunk', 'Up');
  await until('the end', () => !channel('trunk'), 8).catch(() => undefined);
  const lasted = Date.now() - answeredAt;
  check('Asterisk ends the call at its limit', before && !channel('trunk'), `${lasted} ms, limit ${limitMs}`);
  // If it did not, the script still has the line.
  if (channel('trunk')) pressKeys('provider', 'h\\n');
  await noCallsLeft();
}

/** After `limitOfAsterisk`, which proves that the same connector does dial with a good limit. */
async function noLimitNoCall() {
  for (const [what, limitMs] of [
    ['without a limit', ''],
    ['with more than an hour', 3_600_001],
  ]) {
    forget(limitMs);
    const dialled = await until('a call', () => channel('trunk'), 4).catch(() => false);
    check(`Asterisk does not dial ${what}`, !dialled);
    if (dialled) pressKeys('provider', 'a\\n486\\n');
    await noCallsLeft();
  }
}

async function retellCall() {
  asterisk('core set verbose 5'); // the most talkative Asterisk must not print the key either
  const { sessionId } = (await status(await place())).bridge;
  await until('the agent on the call', () => asterisk('core show channels concise').includes('retell'));
  await sleep(1_000);
  await until('the agent hanging up', () => !asterisk('core show channels concise').includes('retell'));
  await noCallsLeft();
  const request = compose(['logs', '--no-log-prefix', 'retell-api']).toString().trim().split('\n').at(-1);
  const { keyIsRight, body, type } = JSON.parse(request);
  const expected = { agent_id: 'agent_e2e', direction: 'outbound', metadata: { sessionId } };
  const passed =
    sessionId && keyIsRight && type === 'application/json' && JSON.stringify(body) === JSON.stringify(expected);
  check('Retell is asked for the call as documented', passed, request);
  const dialled =
    compose(['logs', 'retell-sip'])
      .toString()
      .match(/INVITE (sip:\S+)/)?.[1] ?? '';
  check(
    'the address of the call is dialled over TCP',
    /^sip:call_e2e0123456789abcdef@retell-sip;transport=tcp$/.test(dialled),
    dialled,
  );
  await until('the end of the call', () => existsSync(join(OUT, `whatsapp-${calls}.json`))); // the last words are said first
  check('Retell does not get the number of the person', !compose(['logs', 'retell-sip']).includes(NUMBER));
  checkVoice('the agent', heardBy('retell-sip'), 440, 1_600, 10_000);
  checkVoice('WhatsApp', heardInWhatsApp(calls), 1_600, 440, 10_000);
}

/** With the SIP line filled in, only the numbers of the list go out. The stand-in for Retell plays the provider. */
async function outgoingLine() {
  const invited = (number) => compose(['logs', 'retell-sip']).toString().includes(`INVITE sip:${number}@retell-sip`);
  const [phoneBefore, providerBefore] = ['phone', 'retell-sip'].map((service) => heardBy(service).pcm.length);
  phoneKeys('m\\nsip:15550100003@asterisk\\n');
  await sleep(1_500);
  phoneKeys('m\\nsip:15550100002@asterisk\\n');
  const talking = () => /^PJSIP\/trunk-\S+!.*!Up!/m.test(asterisk('core show channels concise'));
  const pickedUp = await until('the provider picking up', talking, 10).catch(() => false);
  await sleep(5_000);
  check('the call goes on after the provider picks up', pickedUp && talking());
  phoneKeys('h\\n');
  await noCallsLeft();
  await sleep(500);
  check('with a SIP line, a number of the list is dialled', invited('15550100002'));
  check('and one that is not in the list is not', !invited('15550100003'));
  checkVoice('the phone, on the line,', heardBy('phone', phoneBefore), 1_600, 1_000, 4_000);
  checkVoice('the provider', heardBy('retell-sip', providerBefore), 1_000, 1_600, 4_000);
  const from = /INVITE sip:15550100002@[\s\S]*?From: .*sip:15550100009@/;
  check(
    'the provider sees the number of the line',
    from.test(compose(['logs', '--no-log-prefix', 'retell-sip']).toString()),
  );
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'tones'), { recursive: true });
writeFileSync(join(OUT, 'tones/phone.wav'), wav(tone(1_000, 30_000)));
writeFileSync(join(OUT, 'tones/agent.wav'), wav(tone(1_600, 30_000)));
writeFileSync(join(OUT, 'tones/provider.wav'), wav(tone(2_200, 30_000)));

// Outside the processes that are tested, so their own delays are not taken for freezes.
const witness = spawn(process.execPath, [join(HERE, 'freezes.mjs'), '0'], {
  stdio: ['ignore', openSync(join(OUT, 'freezes.log'), 'w'), 'inherit'],
});
let server;
try {
  compose(['down', '--volumes', '--remove-orphans']);
  server = startApi();
  compose(['up', '-d', '--build']);
  await connectInstance();
  await until('the phone registered', () => asterisk('pjsip show contacts').includes('Objects found: 1'));
  await phoneCall();
  await phoneHangsUp();
  await phoneRedirects();
  closedByDefault();
  compose(['up', '-d', 'asterisk'], {
    TRUNK_HOST: 'provider',
    TRUNK_USER: 'e2e-line',
    TRUNK_PASSWORD: 'e2e-line-password',
    TRUNK_CALLER_ID: '+15550100009',
    TRUNK_ALLOWED: TAKES_OVER,
  });
  await asteriskReady();
  compose(['restart', 'phone']); // the new Asterisk does not know it until it registers again
  await until('the phone registered again', () => asterisk('pjsip show contacts').includes('Objects found: 2'));
  await transferToPhone();
  await transferRefused();
  await transferRedirected();
  await connectorDies();
  await limitOfAsterisk();
  await noLimitNoCall();
  await providerDies();
  compose(['up', '-d', 'asterisk'], {
    WHATSAPP_ROUTE: 'retell',
    TRUNK_HOST: 'retell-sip',
    TRUNK_CALLER_ID: '15550100009',
    TRUNK_ALLOWED: '15550100002 _4930XXXX',
  });
  await asteriskReady();
  await retellCall();
  await outgoingLine();
  const logs = compose(['logs']).toString();
  // It is not heard as a silence, so it is not in what is missing.
  const skipped = [...logs.matchAll(/ended: to the phone \d+ B \((\d+) dropped\)/g)].map(([, b]) => b / BYTES_PER_MS);
  console.log(`----  voice skipped in each call because it was over a second late · ${skipped.join(', ')} ms`);
  // Read at the end because the phones write their log in blocks.
  const provider = compose(['logs', '--no-log-prefix', 'provider']).toString();
  check(
    'the provider sees the number of the line in a transfer',
    new RegExp(`INVITE sip:${TAKES_OVER}@[\\s\\S]*?P-Asserted-Identity: .*sip:(\\+|%2B)15550100009@`).test(provider),
  );
  check('and never the one of the person', !provider.includes(NUMBER));
  check(
    'the provider was only asked for the number of the list',
    provider.includes(`INVITE sip:${TAKES_OVER}@`) && !provider.includes(`INVITE sip:${NOT_IN_THE_PBX}@`),
  );
  const shown = new RegExp(`From: .*sip:${NUMBER}@`).test(compose(['logs', 'phone']));
  if (sharesNumber) check('the phone sees the number', shown);
  const leaked = Object.entries(settings).filter(
    ([name, value]) => /TOKEN|PASSWORD|API_KEY/.test(name) && value && logs.includes(value),
  );
  check('no secret in the logs', !leaked.length, leaked.map(([name]) => name).join(' '));
  check('no phone number in the logs', !/1555010\d{4}/.test(compose(['logs', 'connector']).toString()));
} catch (error) {
  check(error.message.split('\n')[0], false);
  try {
    writeFileSync(join(OUT, 'containers.log'), compose(['logs']));
  } catch {
    // Docker is not there: the first message says it.
  }
} finally {
  server?.kill('SIGTERM');
  witness.kill();
  if (!process.env.E2E_KEEP) compose(['down', '--volumes', '--remove-orphans']);
}
if (failures.length) console.log(`${failures.length} failed`);
else
  console.log(
    notJudged.length
      ? `NOT VALID: ${notJudged.length} not judged, repeat it on a machine that does not freeze`
      : 'All passed',
  );
process.exitCode = failures.length ? 1 : notJudged.length ? 2 : 0;
