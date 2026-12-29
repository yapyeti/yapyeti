// Where one writes. The field is always the same, and what is in it stays by chat: nothing that comes takes it away.
import { at, h, paint } from './dom.js';
import { showEnd } from './conversation.js';
import { send } from './sending.js';
import { isOwner, lineName, state, t } from './store.js';
import { LOCALES } from './texts.js';
import { problemText } from './words.js';

const MOST = 10_000;

const why = h('div', { class: 'why', role: 'status' });
const field = h('textarea', {
  key: 'write',
  name: 'text',
  rows: '1',
  oninput: onInput,
  onkeydown: onKey,
  onblur: paintCompose,
});
const enter = h('button', { type: 'submit', class: 'go', key: 'send' });
const form = h('form', { onsubmit: submit }, field, enter);
at('compose').append(why, form);

function grow() {
  field.style.height = 'auto';
  field.style.height = `${field.scrollHeight}px`;
}
new ResizeObserver(([{ contentRect }]) => {
  if (contentRect.width !== grow.width) grow();
  grow.width = contentRect.width;
}).observe(field);

function onInput() {
  if (field.value) state.drafts.set(state.openId, field.value);
  else state.drafts.delete(state.openId);
  grow();
  paintCompose();
}

function onKey(event) {
  // In a phone, Enter makes a new line.
  const isSend = event.key === 'Enter' && !event.shiftKey && !event.isComposing;
  if (isSend && matchMedia('(pointer: fine)').matches) submit(event);
}

function submit(event) {
  event.preventDefault();
  const text = field.value.trim();
  field.focus();
  if (!text || reason().length || text.length > MOST || !state.conversation) return;
  state.drafts.delete(state.openId);
  void send(state.openId, text);
  paintCompose();
  showEnd();
}

/** Somebody who called and never wrote, or whose messages are gone. They have a card, and the panel starts no chats. */
const isWithoutChat = ({ isLoaded, chat, messages, next }) => isLoaded && !chat.last && !messages.size && !next;

/** Why nothing can be sent now. The ones that take long can put the line in the place of the field. */
function reason() {
  const texts = t().chat;
  if (state.conversation && isWithoutChat(state.conversation)) return [problemText('notStarted'), true];
  const line = lineName();
  if (line === 'connecting') return [texts.connecting, false];
  if (line === 'disconnected') return [isOwner() ? texts.blocked : texts.blockedTeam, true];
  if (line !== 'connected') return [texts.waiting, false];
  return state.status.sending === 'stopped' ? [texts.stopped, true] : [];
}

export function paintCompose() {
  const { openId, conversation } = state;
  at('compose').hidden = !openId || conversation?.problem === 'noChat';
  if (!openId) {
    field.value = '';
    return;
  }
  const { chat: texts } = t();
  const draft = state.drafts.get(openId) ?? '';
  if (field.value !== draft) {
    field.value = draft;
    grow();
  }
  field.placeholder = texts.write;
  field.setAttribute('aria-label', texts.write);
  // Safari takes the focus off the field between the press and the click, and loses the click if the label is put again.
  if (enter.textContent !== texts.send) enter.textContent = texts.send;
  const count = draft.trim().length;
  const [blocked, isLong] = reason();
  enter.disabled = Boolean(blocked) || count > MOST;
  // With something written, it stays in sight: it can be copied, and sent when the line is back.
  form.hidden = Boolean(isLong) && !draft && document.activeElement !== field;
  const number = (value) => value.toLocaleString(LOCALES[state.language]);
  const line = blocked ?? (count > MOST ? texts.tooLong(number(count), number(MOST)) : '');
  // Not with each letter, for who hears it.
  paint(why, [line], () => line && h('p', { class: 'blocked' }, line));
}
