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
const written = new Counter('notes_written');
const clashes = new Counter('notes_that_two_changed');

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
    notes_written: ['count>20'],
    notes_that_two_changed: ['count>0'],
    'http_req_duration{what:chats}': ['p(95)<1500'],
    'http_req_duration{what:messages}': ['p(95)<1500'],
    'http_req_duration{what:send}': ['p(95)<500'],
    'http_req_duration{what:photo}': ['p(95)<3000'],
    'http_req_duration{what:card}': ['p(95)<500'],
    'http_req_duration{what:note}': ['p(95)<500'],
    'http_req_duration{what:label}': ['p(95)<500'],
    'http_req_duration{what:search}': ['p(95)<1500'],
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
  const { labels } = ask(cookies[0], 'labels', 'other').json();
  // One note that everybody changes at once.
  const body = JSON.stringify({ id: `everybody-${Date.now()}`, text: 'the note of everybody' });
  const note = http.post(`${PANEL}/api/chats/${id}/notes`, body, { headers: { ...POST, cookie: cookies[0] } }).json();
  return {
    cookies,
    labels: labels.map((label) => label.id),
    shared: { chat: id, note: note.id },
    video: `chats/${id}/files/${messages.find(({ type }) => type === 'video').id}?as=download`,
  };
}

/** Opens the card, and does what a person does with it: a note, another try because the answer was lost, a change, a label. */
function useCard(cookie, chatId, labels) {
  const params = (what) => ({ headers: { ...POST, cookie }, tags: { what } });
  const path = `${PANEL}/api/chats/${chatId}`;
  if (!right(ask(cookie, `chats/${chatId}/card`, 'card'), 200)) return;
  if (Math.random() < 0.4) {
    const id = `note-${exec.vu.idInTest}-${exec.vu.iterationInScenario}-${Date.now()}`;
    const body = JSON.stringify({ id, text: `a note, ${id}. ${'x'.repeat(Math.random() * 2_000)}` });
    if (right(http.post(`${path}/notes`, body, params('note')), 200)) written.add(1);
    right(http.post(`${path}/notes`, body, params('note')), 200);
    const change = JSON.stringify({ text: `changed, ${id}`, version: 1 });
    right(http.post(`${path}/notes/${id}`, change, params('note')), 200);
    if (Math.random() < 0.3) right(http.del(`${path}/notes/${id}?version=2`, null, params('note')), 200);
  }
  if (Math.random() < 0.4) {
    const label = labels[Math.floor(Math.random() * labels.length)];
    right(http.post(`${path}/labels/${label}`, null, params('label')), 200);
    if (Math.random() < 0.5) right(http.del(`${path}/labels/${label}`, null, params('label')), 200);
  }
}

/** Among all of them: a label, a name and a number. */
function search(cookie, labels) {
  const person = Math.floor(Math.random() * 5_000);
  const [query] = [`person ${person}`, `1555010${String(person).padStart(4, '0')}`].sort(() => Math.random() - 0.5);
  const find = (body) =>
    http.post(`${PANEL}/api/search`, JSON.stringify(body), { headers: { ...POST, cookie }, tags: { what: 'search' } });
  const found = find({ query });
  if (right(found, 200)) asExpected.add(found.json().chats.length > 0);
  const label = labels[Math.floor(Math.random() * labels.length)];
  const labelled = find({ label });
  if (right(labelled, 200)) asExpected.add(labelled.json().chats.every((chat) => chat.labels.includes(label)));
}

/** Who comes second is told, with the note as it is now, and nothing is written over. */
function changeTheSame(cookie, { chat, note }) {
  const card = ask(cookie, `chats/${chat}/card`, 'card');
  if (!right(card, 200)) return;
  const { version } = card.json().notes.find(({ id }) => id === note);
  sleep(0.2);
  const body = JSON.stringify({ text: `${__VU} changed it after ${version}`, version });
  const params = { headers: { ...POST, cookie }, tags: { what: 'note' } };
  const answer = http.post(`${PANEL}/api/chats/${chat}/notes/${note}`, body, params);
  if (answer.status !== 409) return right(answer, 200);
  clashes.add(1);
  asExpected.add(answer.json().note.version > version);
}

/** Looks at the chats, opens one, sees a photo and sometimes answers, writes on the card or looks for somebody. */
export function people({ cookies, labels, shared }) {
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
  // A person does one thing after another. Without a pause it is the limit of requests of each one that answers.
  const things = [
    [0.4, () => useCard(cookie, chat.id, labels)],
    [0.3, () => search(cookie, labels)],
    [0.3, () => changeTheSame(cookie, shared)],
  ];
  for (const [part, doIt] of things) {
    if (Math.random() > part) continue;
    sleep(1);
    doIt();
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
