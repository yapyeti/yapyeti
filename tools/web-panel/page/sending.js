// What a person sends. Nothing is sent again by itself: what is repeated is the question, with the same id, which the service
// takes once. If in the end nobody knows whether it left, that is what the page says.
import { ask, askJson } from './api.js';
import { apply } from './load.js';
import { state, update } from './store.js';

const TIMEOUT_MS = 20_000;
const WAITS_S = [1, 2, 4, 8, 15, 30];
/** After an answer that was lost, the ones that say that the service did not have that id. */
const NOT_TAKEN = ['disconnected', 'stopped', 'tooManyPending'];
/** The question was not looked at, so it can be asked again. */
const LATER = ['busy', 'tooManyRequests'];

const later = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1_000));
const retryAtOf = ({ retryAfter }) => retryAfter && Date.now() + retryAfter * 1_000;

/** @returns `taken`, `notSent` (it is sure), `unknown`, or `signedOut`: nobody was in, and it did not leave. */
async function give({ id, chatId, text }, session) {
  let isLost = false;
  let last;
  for (const seconds of [0, ...WAITS_S]) {
    if (seconds) await later(Math.max(seconds, last?.retryAfter ?? 0));
    // Another session can be of a service that started again, and does not remember the id.
    if (state.session !== session) return { state: isLost ? 'unknown' : 'signedOut' };
    try {
      const options = { method: 'POST', body: { id, text }, timeout: TIMEOUT_MS };
      return { state: 'taken', send: await askJson(`chats/${chatId}/messages`, options) };
    } catch (error) {
      last = error;
      if (error.code === 'signedOut') return { state: isLost ? 'unknown' : 'signedOut' };
      if (error.code === 'noNetwork' || error.code === 'failed') isLost = true;
      else if (isLost && !NOT_TAKEN.includes(error.code) && !LATER.includes(error.code)) return { state: 'unknown' };
      else if (!LATER.includes(error.code)) return { state: 'notSent', error: error.code, retryAt: retryAtOf(error) };
    }
  }
  return isLost ? { state: 'unknown' } : { state: 'notSent', error: last.code, retryAt: retryAtOf(last) };
}

/** Whether it did not go out, or nobody knows. The service can take it and say so later, in an event or when asked again. */
const didNotLeave = ({ state: how, send }) =>
  how !== 'taken' ||
  [send.state, state.sends.get(send.id)?.state].some((one) => one === 'notSent' || one === 'unknown');

/**
 * By person and chat, how the last one that was sent ends: what is written after goes out after, also if the network fails in
 * between.
 */
const lines = new Map();
function giveInTurn(one) {
  // Of who wrote it: when its turn comes, another person can be in.
  const { session } = state;
  const line = `${session.user} ${one.chatId}`;
  const before = lines.get(line);
  const mine = (async () => {
    const last = await before;
    if (last && didNotLeave(last))
      return last.state === 'signedOut' ? last : { state: 'notSent', error: 'previousNotSent' };
    return give(one, session);
  })();
  lines.set(line, mine);
  void mine.then(() => lines.get(line) === mine && lines.delete(line));
  return mine;
}

/** What did not leave because the session was over goes back to where it was written, in its order. */
function giveBack(chatId) {
  const mine = [...state.sends.values()].filter(
    (send) => send.isLocal && send.state === 'sending' && send.chatId === chatId,
  );
  for (const { id } of mine) state.sends.delete(id);
  const texts = [...mine.map(({ text }) => text), state.drafts.get(chatId)];
  state.drafts.set(chatId, texts.filter(Boolean).join('\n'));
}

/** Whether an event said what the answer did not. */
const isKnown = (id) => state.sends.has(id) && !state.sends.get(id).isLocal;

export async function send(chatId, text) {
  const { session } = state;
  const id = crypto.randomUUID();
  const mine = { id, chatId, text, by: session.user, at: Date.now(), state: 'sending', isLocal: true };
  state.sends.set(id, mine);
  update('log');
  const found = await giveInTurn(mine);
  // Another person is in, or this one left: there is nothing to put it on.
  if (!state.sends.has(id)) return;
  if (found.state === 'taken') return apply('send', found.send);
  if (isKnown(id)) return;
  if (found.state === 'signedOut') giveBack(state.sends.get(id).chatId);
  else {
    const { state: how, error, retryAt } = found;
    state.sends.set(id, { ...state.sends.get(id), state: how, error, retryAt });
  }
  update();
}

/** First the new one, and the old one goes away when that is taken: if it is refused, the text is still there. */
export async function sendAgain(old) {
  if (state.again.get(old.id)?.state === 'sending') return;
  const next = { id: crypto.randomUUID(), chatId: old.chatId, text: old.text };
  state.again.set(old.id, { id: next.id, state: 'sending' });
  update('log', 'filters', 'rows');
  const found = await giveInTurn(next);
  if (!state.again.has(old.id)) return;
  if (found.state === 'taken') {
    state.again.set(old.id, { id: next.id, state: 'taken' });
    apply('send', found.send);
    void takeAway(old);
  } else {
    const how = found.state === 'unknown' || isKnown(next.id) ? 'unknown' : 'refused';
    state.again.set(old.id, { id: next.id, state: how, error: found.error ?? old.error, retryAt: found.retryAt });
  }
  update('log', 'filters', 'rows');
}

/** The old one, when the new one is taken. If it stays in the service, somebody would send it again. */
async function takeAway(old) {
  const { session } = state;
  for (const seconds of [0, ...WAITS_S]) {
    await later(seconds);
    if (state.session !== session || !(await discard(old))) return;
  }
}

/** Gives back the code of what went wrong, if something did. */
export async function discard({ id, isLocal }) {
  try {
    await ask(`sends/${id}`, { method: 'DELETE' });
  } catch (error) {
    // If only the page knows it, there is nothing to wait for.
    if (!isLocal) return error.code;
  }
  state.sends.delete(id);
  state.again.delete(id);
  update('log', 'filters', 'rows');
  return undefined;
}
