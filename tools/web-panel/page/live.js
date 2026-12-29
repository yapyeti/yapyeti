// The events of the service, for as long as the page is open. The browser connects again by itself after a cut, but not after
// an answer that is not 200, nor when the network dies without a word: for that there is a beat every 15 seconds.
import { askJson } from './api.js';

const SILENCE_MS = 40_000;
const WATCH_MS = 5_000;
const WAITS_S = [3, 6, 12, 30];
const TYPES = [
  'status',
  'ready',
  'message',
  'chat',
  'joined',
  'send',
  'note',
  'labels',
  'forgotten',
  'phone',
  'ringEnd',
  'reload',
  'beat',
  'replaced',
  'signedOut',
];

let events;
let handlers;
let watch;
let nextTry;
let tries = 0;
let heardAt = 0;

/** `handlers.event(type, data)` and `handlers.line(name)`: open or cut. */
export function listen(given) {
  handlers = given;
  tries = 0;
  open();
}

export function hangUp() {
  clearInterval(watch);
  clearTimeout(nextTry);
  events?.close();
  events = undefined;
}

function open() {
  hangUp();
  const own = new EventSource('/api/events');
  events = own;
  heardAt = Date.now();
  for (const type of TYPES) {
    own.addEventListener(type, ({ data }) => {
      if (events !== own) return;
      heardAt = Date.now();
      if (type === 'status') {
        tries = 0;
        handlers.line('open');
      }
      // To connect again would push out another page, or find nobody in.
      if (type === 'replaced' || type === 'signedOut') hangUp();
      if (type !== 'beat') handlers.event(type, JSON.parse(data));
    });
  }
  own.addEventListener('error', () => {
    if (events !== own) return;
    handlers.line('cut');
    heardAt = Date.now();
    if (own.readyState === EventSource.CLOSED) later();
  });
  watch = setInterval(() => {
    if (Date.now() - heardAt < SILENCE_MS) return;
    handlers.line('cut');
    open();
  }, WATCH_MS);
}

/** After some seconds, and only if somebody is still in. */
function later() {
  hangUp();
  nextTry = setTimeout(tryAgain, WAITS_S[Math.min(tries++, WAITS_S.length - 1)] * 1_000);
}

async function tryAgain() {
  const mine = nextTry;
  const session = await askJson('session').catch(() => undefined);
  if (nextTry !== mine || events) return;
  if (!session) return later();
  if (session.user) return open();
  handlers.event('signedOut', {});
}

/** Now, because the network came back or a person asks for it. */
export function listenAgain() {
  if (!handlers) return;
  clearTimeout(nextTry);
  open();
}
