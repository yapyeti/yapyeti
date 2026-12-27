// Something that was sent from the panel and is not among the messages: on its way, not sent, or nobody knows.
import { sendsOf } from './changes.js';
import { button, byKey, h } from './dom.js';
import { discard, sendAgain } from './sending.js';
import { go } from './routes.js';
import { canSend, state, t, update } from './store.js';
import { dayOf, hour, problemText, shortDay } from './words.js';

const MINUTE_MS = 60_000;
/** From here on it seems that it is stuck. YapYeti leaves some time between messages, so it can take a minute. */
export const SLOW_MS = 10_000;

const wakes = new Map();
/** It is painted again when its time comes. */
function wakeUpAt(id, time) {
  clearTimeout(wakes.get(id));
  const wake = () => {
    wakes.delete(id);
    update('log');
  };
  wakes.set(id, setTimeout(wake, Math.min(time - Date.now() + 200, 2 ** 31 - 1)));
}

function waitText(retryAt) {
  const texts = t().send;
  if (retryAt - Date.now() < MINUTE_MS) return texts.soon;
  return dayOf(retryAt) === dayOf(Date.now())
    ? texts.from(hour(retryAt))
    : texts.fromDay(shortDay(retryAt), hour(retryAt));
}

/** The focus goes to the next thing to decide, or to where one writes. */
function focusNext(chatId) {
  const left = sendsOf(chatId, [...(state.conversation?.messages.values() ?? [])]);
  const next = left.find(({ id }) => byKey(`discard-${id}`));
  (next ? byKey(`discard-${next.id}`) : byKey('title'))?.focus();
}

function buttonsOf(send, { state: how, error, retryAt }) {
  const texts = t().send;
  const isEarly = retryAt > Date.now();
  if (isEarly) wakeUpAt(send.id, retryAt);
  const again = () => {
    const { chatId } = send;
    void sendAgain(send);
    if (state.openId === chatId) byKey('title')?.focus();
  };
  const away = async () => {
    const code = await discard(send);
    state.problem = code && code !== 'signedOut' ? code : null;
    update('notices');
    if (!code) focusNext(send.chatId);
  };
  const unsent = () => {
    go({ view: 'inbox', pane: 'list' });
    Object.assign(state, { filter: 'unsent', query: '' });
    update('filters', 'rows');
    byKey('unsent')?.focus();
  };
  return h(
    'div',
    { class: 'doubt' },
    h('p', null, how === 'unknown' ? texts.unknown : problemText(error)),
    isEarly && h('p', null, waitText(retryAt)),
    error === 'tooManyPending' && button(`unsent-${send.id}`, texts.showUnsent, 'plain', unsent),
    button(`discard-${send.id}`, how === 'unknown' ? texts.didLeave : texts.discard, 'plain', away),
    error !== 'notOnWhatsApp' &&
      button(`again-${send.id}`, how === 'unknown' ? texts.lookedAgain : texts.again, 'plain', again, {
        disabled: !canSend() || isEarly,
      }),
  );
}

export function sendBox(send, view) {
  const { state: how, text, by, isAgain, at } = view;
  const isStuck = how === 'notSent' || how === 'unknown';
  const isSlow = how === 'sending' && Date.now() - at > SLOW_MS;
  if (how === 'sending' && !isSlow) wakeUpAt(send.id, at + SLOW_MS);
  const isOther = by && by !== state.session?.user;
  const name = { unknown: 'unsure', notSent: 'refused' }[how];
  return h(
    'div',
    { class: ['message mine', name].filter(Boolean).join(' ') },
    h('p', { class: 'author' }, isOther && by),
    h(
      'div',
      { class: 'bubble' },
      h('span', { class: 'unseen' }, `${isOther ? by : t().chat.you}: `),
      h('p', null, text),
    ),
    h(
      'div',
      { class: 'aside' },
      h('time', null, hour(at)),
      h('span', { class: how === 'notSent' && 'bad' }, t().state[how]),
    ),
    isSlow && h('div', { class: 'doubt' }, h('p', null, t().send.slow)),
    isAgain && h('div', { class: 'doubt' }, h('p', null, t().send.sendingAgain)),
    isStuck && !isAgain && buttonsOf(send, view),
  );
}
