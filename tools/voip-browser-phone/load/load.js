// The pages, for k6. Started by run.mjs, which plays the other side of the calls.
import { check, fail, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';
import { WebSocket } from 'k6/websockets';

const { PAGE, PASSWORD, DURATION } = __ENV;
const HEADERS = { origin: PAGE, 'content-type': 'application/json' };
const PAGES_PER_PERSON = 10;
const WAITING = 50;
const CALLERS = 5;
const FRAME_MS = 40;
const DURATION_MS = Number(DURATION.slice(0, -1)) * (DURATION.endsWith('m') ? 60_000 : 1_000);

const signInMs = new Trend('sign_in_ms', true);
const signedIn = new Rate('signed_in');
const beatGapMs = new Trend('beat_gap_ms', true);
const ringMs = new Trend('ring_ms', true);
const activeMs = new Trend('active_ms', true);
const callsAsExpected = new Rate('calls_as_expected');
const callsHeard = new Rate('calls_heard');
const refused = new Rate('forbidden_refused');
const calls = new Counter('calls');
const answered = new Counter('calls_answered');
const rings = new Counter('rings');
const pagesCut = new Counter('pages_cut');

const forAll = { executor: 'per-vu-iterations', iterations: 1, maxDuration: `${DURATION_MS / 1_000 + 60}s` };
export const options = {
  scenarios: {
    waits: { ...forAll, exec: 'waits', vus: WAITING },
    calls: { ...forAll, exec: 'places', vus: CALLERS },
    answers: { ...forAll, exec: 'answers', vus: 1 },
    forbidden: { ...forAll, exec: 'forbidden', vus: 1 },
    enters: { executor: 'constant-vus', exec: 'enters', vus: 20, duration: `${DURATION_MS / 1_000}s` },
  },
  thresholds: {
    signed_in: ['rate==1'],
    sign_in_ms: ['p(95)<10000'], // four passwords are checked at once, and the rest try again a second later
    beat_gap_ms: ['p(95)<4000', 'max<9000'], // a page takes nine seconds of silence for a network that is cut
    ring_ms: ['p(95)<2500'],
    active_ms: ['p(95)<2500'],
    calls_as_expected: ['rate>0.99'],
    calls_heard: ['rate>0.99'],
    forbidden_refused: ['rate==1'],
    calls: [`count>${Math.floor(DURATION_MS / 2_500)}`],
    // Without these, nothing that rings would also be within the limits.
    calls_answered: [`count>${Math.floor(DURATION_MS / 12_000)}`],
    rings: [`count>${Math.floor(DURATION_MS / 6_000) * WAITING}`],
    pages_cut: ['count<1'],
  },
  summaryTrendStats: ['med', 'p(95)', 'max'],
};

/** As a person: if there are too many at once, tries again when it is told. */
function signIn(user) {
  const from = Date.now();
  for (let i = 0; i < 30; i++) {
    const answer = http.post(`${PAGE}/login`, JSON.stringify({ user, password: PASSWORD }), { headers: HEADERS });
    if (answer.status === 200) {
      signInMs.add(Date.now() - from);
      signedIn.add(true);
      return answer.headers['Set-Cookie'].split(';')[0];
    }
    if (answer.status !== 503) break;
    sleep(1 + Math.random());
  }
  signedIn.add(false);
  return fail(`${user} did not come in`);
}

export function setup() {
  const some = (count, user) => Array.from({ length: count }, (_, i) => signIn(`${user}${i}`));
  return { waits: some(WAITING / PAGES_PER_PERSON, 'waits'), calls: some(CALLERS, 'calls'), answers: signIn('answers'), forbidden: signIn('answers') };
}

/** An open page. `on` has what it does with each message, and `sound`. */
function open(cookie, on) {
  const socket = new WebSocket(`${PAGE.replace('http', 'ws')}/line`, null, { headers: { origin: PAGE, cookie } });
  socket.binaryType = 'arraybuffer';
  socket.isWanted = true;
  const send = (data) => socket.readyState === 1 && socket.send(data);
  const page = {
    ask: (message) => send(JSON.stringify(message)),
    speak: () => send(new Uint8Array(FRAME_MS * 32).fill(7).buffer),
    close() {
      socket.isWanted = false;
      socket.close();
    },
  };
  const openedAt = Date.now();
  let heardAt;
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return on.sound?.(data);
    const message = JSON.parse(data);
    if (message.type === 'beat') {
      if (heardAt) beatGapMs.add(Date.now() - heardAt);
      heardAt = Date.now();
    }
    on[message.type]?.(message);
  };
  socket.onopen = () => on.open?.();
  socket.onclose = ({ code }) => {
    if (!socket.isWanted) return;
    pagesCut.add(1);
    console.warn(`a page of ${exec.scenario.name} was cut after ${Date.now() - openedAt} ms: ${code}`);
  };
  return page;
}

export function waits(sessions) {
  const page = open(sessions.waits[exec.scenario.iterationInTest % sessions.waits.length], {
    ring: ({ id }) => {
      const [, startedAt] = /^IN(\d+)/.exec(id);
      rings.add(1);
      ringMs.add(Date.now() - Number(startedAt));
    },
  });
  setTimeout(() => page.close(), DURATION_MS);
}

/** Speaks while the call is active, and counts what it hears. */
function voice(page) {
  let talking;
  const self = {
    heard: 0,
    start: () => (talking = setInterval(() => page().speak(), FRAME_MS)),
    stop: () => talking && clearInterval(talking),
  };
  return self;
}

/** One call after another. Each one ends in another way, and the last digit of the number says how: see run.mjs. */
export function places(sessions) {
  const cookie = sessions.calls[exec.scenario.iterationInTest];
  const until = Date.now() + DURATION_MS;
  let own = 0;
  let page;
  const next = () => {
    if (Date.now() > until) return page.close();
    const digit = own++ % 10;
    const from = Date.now();
    const sound = voice(() => page);
    let isActive = false;
    let isDone = false;
    const done = (isRight, state) => {
      if (isDone) return;
      isDone = true;
      sound.stop();
      clearTimeout(late);
      calls.add(1);
      callsAsExpected.add(isRight);
      if (!isRight) console.warn(`a call to ...${digit} ended as ${state}`);
      if (isActive) callsHeard.add(sound.heard > 0);
      setTimeout(next, 200);
    };
    const late = setTimeout(() => done(false, 'nothing'), 20_000);
    on.sound = ({ byteLength }) => (sound.heard += byteLength);
    on.call = ({ own: whose, state, reason }) => {
      if (whose !== own) return;
      if (state === 'active') {
        isActive = true;
        activeMs.add(Date.now() - from);
        sound.start();
        if (digit === 7) return;
        setTimeout(() => {
          if (isDone) return;
          if (digit < 5) return page.ask({ type: 'hangup' });
          // The tab is closed in the middle of the call.
          sound.stop();
          page.close();
          on.open = () => done(true);
          page = open(cookie, on);
        }, 2_000);
      }
      if (state === 'ended') done(reason === { 7: 'peer', 8: 'declined' }[digit] || (!(digit in { 7: 1, 8: 1 }) && reason === 'you'), reason);
    };
    page.ask({ type: 'dial', own, number: `155501000${__VU % 10}${digit}` });
  };
  const on = { open: () => setTimeout(next, 1_000) };
  page = open(cookie, on);
}

/** Takes what rings, one at a time. */
export function answers(sessions) {
  let own = 0;
  let sound;
  const page = open(sessions.answers, {
    ring({ id }) {
      if (sound) return;
      sound = voice(() => page);
      page.ask({ type: 'answer', own: ++own, id });
    },
    sound: ({ byteLength }) => sound && (sound.heard += byteLength),
    call({ state, reason }) {
      if (state === 'active') {
        answered.add(1);
        sound.start();
        setTimeout(() => page.ask({ type: 'hangup' }), 2_000);
      }
      if (state !== 'ended') return;
      sound.stop();
      calls.add(1);
      callsAsExpected.add(reason === 'you' || reason === 'peer');
      callsHeard.add(sound.heard > 0);
      sound = undefined;
    },
  });
  setTimeout(() => {
    sound?.stop();
    page.close();
  }, DURATION_MS);
}

/** Asks the service, without the page, for numbers that the instance does not let call. run.mjs looks at whether any rang. */
export function forbidden(sessions) {
  const numbers = ['34600000000', '1', '+15550100000', '15550100000@s.whatsapp.net', '155501000001234567', '*', '1555*'];
  let own = 0;
  const page = open(sessions.forbidden, {
    call: ({ state, reason }) => state !== 'calling' && refused.add(state === 'ended' && reason === 'notAllowed'),
  });
  const asking = setInterval(() => page.ask({ type: 'dial', own: ++own, number: numbers[own % numbers.length] }), 1_000);
  setTimeout(() => {
    clearInterval(asking);
    page.close();
  }, DURATION_MS);
}

/** Each one is another person: the password of the same one is checked once at a time. */
export function enters() {
  const cookie = signIn(`enters${__VU}`);
  const mine = http.get(`${PAGE}/session`, { headers: { cookie } });
  check(mine, { 'the session answers': ({ status }) => status === 200 });
  http.post(`${PAGE}/logout`, '{}', { headers: { ...HEADERS, cookie } });
  sleep(2 + Math.random() * 2);
}
