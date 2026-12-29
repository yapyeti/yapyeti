// The calls: who rings, for everybody who has the panel open, and the one that this page is on. The voice goes through a line
// that is opened for each call, and the sound is the one of the page of tools/voip-browser-phone.
import { Sound } from '../../voip-browser-phone/page/sound.js';
import { post } from './api.js';
import { knownChat } from './changes.js';
import { byKey, say } from './dom.js';
import { go } from './routes.js';
import { lineName, state, t, update, updateSoon } from './store.js';
import { nameOf } from './words.js';

/** The phone says something every three seconds. Without it, the network was cut and the browser does not know yet. */
const SILENCE_MS = 8_000;
const MAX_BACKLOG_BYTES = 16_000; // half a second of voice: later than that, it is better lost
/** If it goes on ringing after that, the phone could not decline it, and nobody says so. */
const DECLINE_MS = 10_000;
/** What another person did with a call is seen for a moment, and nobody has to close it. */
const BRIEF_MS = 6_000;
const MOST_MISSED = 20;
/** What waits for each decline, by the id of the ring: after somebody answers, the same ring can come again as a new one. */
const declines = new Map();

export const sound = new Sound(() => updateSoon('call'));
/** The line of the call of now: `{ socket, heardAt }`. */
let line;
let wakeLock;
let count = 0;

/** Whether this page is on a call, or making one. */
export const isBusy = () => Boolean(state.call) && state.call.state !== 'ended';
/** The one that is on the screen. While somebody talks, the rest of the team is who answers. */
export const ringOf = () => (isBusy() ? undefined : state.phone?.rings[0]);
const ringing = (id) => state.phone?.rings.find((ring) => ring.id === id);
export const canCall = () => state.phone?.line === 'ready' && lineName() === 'connected';

/** With what the page has learned since. After a start of the service, the same person has another id. */
export function asIsNow(chat) {
  if (!chat) return undefined;
  const isSame = ({ number }) => number && number === chat.number;
  return knownChat(chat.id) ?? [...state.chats.values()].find(isSame) ?? chat;
}
const whoIs = ({ chat, number }) => nameOf(asIsNow(chat) ?? { number });

/** The card of who calls, beside their chat. */
export function seePerson(given) {
  const chat = asIsNow(given);
  go({ view: 'inbox', pane: 'card', openId: chat.id });
  const { conversation } = state;
  // Of somebody who is not in the list, until the service says the rest.
  if (!conversation || conversation.chat) return;
  conversation.chat = chat;
  update();
}

// ---- what the service says to every page

export function hearPhone(type, data) {
  if (type === 'ringEnd') ringEnds(data);
  else setPhone(data);
  updateSoon('call', 'card', 'head', 'notices');
}

function setPhone({ line: how, rings }) {
  const before = state.phone?.rings ?? [];
  const seen = (id) => before.find((ring) => ring.id === id);
  // Whoever signed in already pressed something, before there was anything to sound.
  if (!state.phone) setTimeout(() => navigator.userActivation?.hasBeenActive && turnSoundOn());
  // Another call can find the microphone free.
  if (!rings.length) state.microphone = null;
  state.phone = { line: how, rings: rings.map((ring) => ({ ...seen(ring.id), ...ring })) };
  // Who has the number hidden can be recognized when the call is already answered.
  const answered = rings.find(({ id }) => id === state.call?.id);
  if (answered?.chat) state.call.chat ??= answered.chat;
  const fresh = rings.find(({ id }) => !seen(id));
  if (fresh && !isBusy()) say(t().call.ringing(whoIs(fresh)));
}

function ringEnds({ id, reason, number, chat }) {
  if (state.phone) state.phone.rings = state.phone.rings.filter((ring) => ring.id !== id);
  const { call } = state;
  if (call?.id === id && isBusy()) {
    call.chat ??= chat;
    // From when it is asked for, only its own line knows how it goes.
    if (call.state !== 'microphone' || call.isAsked) return;
    dropCall();
  }
  tellEnd({ reason, number, chat });
}

/** What came of who called, if it was not this page who took it. */
function tellEnd({ reason, number, chat }) {
  if (reason === 'missed') miss({ number, chat });
  if (isBusy() || !['missed', 'taken', 'elsewhere', 'declined'].includes(reason)) return;
  say(`${whoIs({ chat, number })}. ${t().call.rings[reason]}`);
  if (reason !== 'missed') showBriefly({ chat, number, ring: reason });
}

/** Without the service nobody knows if they go on ringing. When it is back, it says it. */
export function forgetRings() {
  if (state.phone) state.phone.rings = [];
}

function showBriefly(shown) {
  // How a call of this person ended waits for them to write a note.
  if (state.call) return;
  const brief = { ...shown, state: 'ended', isBrief: true };
  state.call = brief;
  setTimeout(() => state.call === brief && closeCall(), BRIEF_MS);
}

/** The calls of a person that nobody answered are one notice. */
function miss({ number, chat }) {
  const key = number ?? chat?.id ?? '';
  const times = (state.missed.get(key)?.times ?? 0) + 1;
  state.missed.delete(key);
  state.missed.set(key, { chat, number, times, at: Date.now() });
  if (state.missed.size > MOST_MISSED) state.missed.delete(state.missed.keys().next().value);
}

export function forgetMissed(key) {
  state.missed.delete(key);
  update('notices');
}

// ---- a call of this page

const microphoneProblem = (error) =>
  ({ NotAllowedError: 'micDenied', NotFoundError: 'micMissing', OverconstrainedError: 'micMissing' })[error.name] ??
  'micBusy';

/** The microphone goes first: nobody should be called, or answered, without being able to speak. */
async function begin(call, request) {
  if (isBusy()) return;
  const own = { ...call, own: ++count, state: 'microphone' };
  const isWanted = () => state.call === own && own.state !== 'ended';
  state.call = own;
  state.microphone = null;
  update('call', 'card', 'head', 'notices');
  byKey('call-state')?.focus();
  try {
    if (!globalThis.isSecureContext || !navigator.mediaDevices) throw Object.assign(new Error(), { name: 'Insecure' });
    const onLost = () => {
      own.isUnheard = true;
      updateSoon('call');
    };
    await sound.startCall(sendVoice, onLost, isWanted);
  } catch (error) {
    if (!isWanted()) return;
    state.microphone = error.name === 'Insecure' ? 'micInsecure' : microphoneProblem(error);
    // Who called goes on ringing, and the reason is told there.
    if (own.id) dropCall();
    else finish(own, state.microphone);
    return updateSoon('call', 'card', 'head');
  }
  // They hung up meanwhile, or somebody else answered.
  if (!isWanted()) return;
  openLine(own, request);
  void keepScreen();
}

export function callTo(chat) {
  if (!canCall()) return;
  // Beside a call there may be room for only one of them.
  if (state.pane === 'list') go({ pane: 'chat' });
  void begin({ direction: 'outgoing', chat, number: chat.number }, { type: 'dial', number: chat.number });
}

export function answer(ring) {
  if (isBusy()) return;
  const { id, chat, number } = ring;
  // Whoever answers no longer waits for a decline of before.
  Object.assign(ring, { problem: undefined, isDeclining: false });
  void begin({ direction: 'incoming', id, chat, number }, { type: 'answer', id });
  if (chat) seePerson(chat);
}

/** It rings for everybody until the phone says that it does not. */
export async function decline(id) {
  // The service says each ring again with what it finds out, so it is looked for each time.
  const change = (how) => {
    Object.assign(ringing(id) ?? {}, how);
    updateSoon('call');
  };
  change({ isDeclining: true, problem: undefined });
  clearTimeout(declines.get(id));
  const wait = setTimeout(() => {
    declines.delete(id);
    if (ringing(id)?.isDeclining) change({ isDeclining: false, problem: 'notDeclined' });
  }, DECLINE_MS);
  declines.set(id, wait);
  try {
    await post('phone/decline', { id });
  } catch ({ code }) {
    clearTimeout(wait);
    change({ isDeclining: false });
    // It ended meanwhile.
    if (code === 'noRing' || code === 'signedOut') return;
    state.problem = code;
    updateSoon('notices');
  }
}

function openLine(call, request) {
  const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/phone/line`);
  socket.binaryType = 'arraybuffer';
  const own = { socket, heardAt: Date.now() };
  line = own;
  let isOpen = false;
  socket.onopen = () => {
    isOpen = true;
    call.isAsked = true;
    own.heardAt = Date.now();
    socket.send(JSON.stringify({ ...request, own: call.own }));
  };
  socket.onmessage = ({ data }) => {
    if (line !== own) return;
    own.heardAt = Date.now();
    if (typeof data !== 'string') return sound.play(data);
    const message = JSON.parse(data);
    if (message.type === 'call' && message.own === call.own) hearCall(call, message);
    if (message.type === 'ringEnd' && message.id === call.id) loseRing(call, message);
  };
  socket.onclose = () => line === own && finish(call, isOpen ? 'connection' : 'noLine');
}

/** Another person was faster, or who called had just hung up. It is only said here, and the call never starts. */
function loseRing(call, { reason }) {
  if (call.state !== 'microphone' || reason === 'yours') return;
  dropCall();
  const ring = ringing(call.id);
  if (!ring) tellEnd({ ...call, reason });
  // The event that ends it is on its way, and it is told then. Or somebody is declining it, and it can go on ringing.
  else if (reason === 'taken') ring.problem = 'taken';
  updateSoon('call', 'card', 'head', 'notices');
}

function hearCall(call, { state: now, number, reason }) {
  if (now === 'ended') return finish(call, reason);
  Object.assign(call, { state: now, number: call.number ?? number });
  if (now === 'active') call.since ??= Date.now();
  updateSoon('call', 'card', 'head');
}

const sendVoice = (pcm) => {
  const socket = line?.socket;
  if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < MAX_BACKLOG_BYTES) socket.send(pcm);
};

function closeLine() {
  const { socket } = line ?? {};
  line = undefined;
  socket?.close();
  sound.endCall();
  releaseScreen();
}

/** How it ended stays until the person closes it: it is when they write down what was said. */
function finish(call, reason) {
  if (call.state === 'ended') return;
  closeLine();
  const seconds = call.since && (Date.now() - call.since) / 1_000;
  Object.assign(call, { state: 'ended', reason, seconds });
  updateSoon('call', 'card', 'head');
}

/** Without waiting for the phone: the network can be cut. */
export function hangUpCall() {
  const { call } = state;
  if (!isBusy()) return;
  if (line?.socket.readyState === WebSocket.OPEN) line.socket.send('{"type":"hangup"}');
  finish(call, 'you');
  update('call', 'card', 'head');
  (byKey('call-note') ?? byKey('call-close'))?.focus();
}

export function toggleMute() {
  const { call } = state;
  call.isMuted = !call.isMuted;
  sound.mute(call.isMuted);
  update('call');
}

/** Nothing stays of it, as when who was in leaves. */
export function dropCall() {
  closeLine();
  sound.tone();
  state.call = null;
}

export function closeCall() {
  if (isBusy()) return;
  state.call = null;
  update('call', 'card', 'head');
}

/** The card of who was on the call, ready to write in it. What was already being written there stays. */
export function noteCall() {
  const { chat } = state.call;
  closeCall();
  seePerson(chat);
  byKey('note')?.focus();
}

// ---- the screen and the sound of the browser

/** A mobile that locks its screen stops the page, and with it the call. The browser forgets it when the page is not seen. */
async function keepScreen() {
  const lock = await navigator.wakeLock?.request('screen').catch(() => undefined);
  releaseScreen();
  wakeLock = lock;
  if (!isBusy()) releaseScreen();
}

function releaseScreen() {
  void wakeLock?.release().catch(() => undefined);
  wakeLock = undefined;
}

/** A browser does not let a page sound before somebody presses something in it. */
export function turnSoundOn() {
  if (state.phone && !sound.isOn) void sound.turnOn().catch((error) => console.warn(error));
}
for (const event of ['pointerup', 'keydown']) addEventListener(event, turnSoundOn);

addEventListener('beforeunload', (event) => isBusy() && event.preventDefault());
addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  sound.wake();
  if (isBusy()) void keepScreen();
});
setInterval(() => line && Date.now() - line.heardAt > SILENCE_MS && finish(state.call, 'connection'), 1_000);
