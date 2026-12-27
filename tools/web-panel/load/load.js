// The people, for k6. Started by run.mjs, which has the pages that stay open and whoever writes to the account.
import { check, fail, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';

const { PANEL, PASSWORD, DURATION } = __ENV;
const PEOPLE = Number(__ENV.PEOPLE);
const POST = { origin: PANEL, 'content-type': 'application/json' };

const asExpected = new Rate('answers_as_expected');
const strangersOut = new Rate('strangers_out');
const sent = new Counter('messages_sent');
const shown = new Counter('files_shown');

export const options = {
  scenarios: {
    people: { executor: 'constant-vus', exec: 'people', vus: PEOPLE, duration: DURATION },
    // Whoever guesses passwords is stopped by the brake, and does not take the place of the rest.
    strangers: {
      executor: 'constant-arrival-rate',
      exec: 'strangers',
      rate: 10,
      duration: DURATION,
      preAllocatedVUs: 10,
    },
    videos: { executor: 'constant-vus', exec: 'videos', vus: 4, duration: DURATION },
  },
  thresholds: {
    answers_as_expected: ['rate>0.99'],
    strangers_out: ['rate==1'],
    messages_sent: ['count>20'],
    files_shown: ['count>20'],
    'http_req_duration{what:chats}': ['p(95)<1500'],
    'http_req_duration{what:messages}': ['p(95)<1500'],
    'http_req_duration{what:send}': ['p(95)<500'],
    'http_req_duration{what:photo}': ['p(95)<3000'],
  },
  summaryTrendStats: ['med', 'p(95)', 'max'],
};

function signIn(user) {
  for (let i = 0; i < 60; i++) {
    const answer = http.post(`${PANEL}/api/login`, JSON.stringify({ user, password: PASSWORD }), {
      headers: POST,
      // Each one with their own browser: in the same one, who signs in ends the session of the one before.
      jar: new http.CookieJar(),
      tags: { what: 'login' },
    });
    if (answer.status === 200) return answer.headers['Set-Cookie'].split(';')[0];
    if (answer.status !== 503) break;
    sleep(1 + Math.random());
  }
  return fail(`${user} did not come in`);
}

const right = (answer, status) => {
  const isRight = answer.status === status;
  asExpected.add(isRight);
  if (!isRight)
    console.warn(`${answer.request.url.replace(PANEL, '').split('/').slice(0, 3).join('/')}: ${answer.status}`);
  return isRight;
};
const ask = (cookie, path, what, more = {}) =>
  http.get(`${PANEL}/api/${path}`, { headers: { cookie }, tags: { what }, ...more });

export function setup() {
  const cookies = Array.from({ length: PEOPLE }, (_, i) => signIn(`person${i}`));
  const { id } = ask(cookies[0], 'chats', 'other')
    .json()
    .chats.find(({ name }) => name === 'Person 0');
  const { messages } = ask(cookies[0], `chats/${id}/messages`, 'other').json();
  return { cookies, video: `chats/${id}/files/${messages.find(({ type }) => type === 'video').id}?as=download` };
}

/** Looks at the chats, opens one, sees a photo and sometimes answers. */
export function people({ cookies }) {
  const cookie = cookies[(__VU - 1) % PEOPLE];
  const first = ask(cookie, 'chats', 'chats');
  if (!right(first, 200)) return sleep(1);
  const { chats, next } = first.json();
  right(ask(cookie, `chats?after=${encodeURIComponent(next)}`, 'chats'), 200);
  const chat = chats[Math.floor(Math.random() * chats.length)];
  const opened = ask(cookie, `chats/${chat.id}/messages`, 'messages');
  if (!right(opened, 200)) return sleep(1);
  const photo = opened.json().messages.find(({ type }) => type === 'photo');
  if (photo) {
    const file = ask(cookie, `chats/${chat.id}/files/${photo.id}`, 'photo', { responseType: 'binary' });
    if (right(file, 200) && check(file, { 'the photo is whole': ({ body }) => body.byteLength > 150_000 }))
      shown.add(1);
  }
  if (Math.random() < 0.3) {
    const id = `load-${exec.vu.idInTest}-${exec.vu.iterationInScenario}-${Date.now()}`;
    const body = JSON.stringify({ id, text: `an answer, ${id}` });
    const params = { headers: { ...POST, cookie }, tags: { what: 'send' } };
    if (right(http.post(`${PANEL}/api/chats/${chat.id}/messages`, body, params), 202)) sent.add(1);
    // As a page that lost the answer.
    right(http.post(`${PANEL}/api/chats/${chat.id}/messages`, body, params), 202);
  }
  sleep(1.5 + Math.random());
}

/** The largest file, by several at once: they wait for their turn. */
export function videos({ cookies, video }) {
  right(ask(cookies[__VU % PEOPLE], video, 'video', { responseType: 'none', timeout: '60s' }), 200);
  sleep(3);
}

export function strangers() {
  const body = JSON.stringify({ user: `person${__ITER % PEOPLE}`, password: 'not the password' });
  const { status } = http.post(`${PANEL}/api/login`, body, { headers: POST, tags: { what: 'login' } });
  strangersOut.add([401, 429, 503].includes(status));
}
