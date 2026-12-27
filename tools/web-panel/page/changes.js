// What an event changes in what the page knows. Each one can be applied twice, and gives the same.
import { state } from './store.js';

const byNew = (a, b) => b.at - a.at || (a.id < b.id ? 1 : -1);
export const newestFirst = (rows) => [...rows].sort(byNew);
export const oldestFirst = (rows) => [...rows].sort((a, b) => byNew(b, a));

export const changes = {
  chat(chat) {
    state.chats.set(chat.id, chat);
    if (state.conversation?.id === chat.id) state.conversation.chat = chat;
  },

  message({ chatId, message }) {
    if (state.conversation?.id === chatId) state.conversation.messages.set(message.id, message);
  },

  send(send) {
    const { id } = send;
    if (send.state === 'discarded') return void state.sends.delete(id);
    const known = state.sends.get(id);
    // How it ended can come before the answer that says that it was taken.
    if (send.state === 'sending' && known && !known.isLocal && known.state !== 'sending') return;
    state.sends.set(id, send);
  },

  /** Two chats were the same person. What was being written, and sent, goes with the one that stays. */
  joined({ chatId, oldId }) {
    state.chats.delete(oldId);
    for (const send of state.sends.values()) if (send.chatId === oldId) send.chatId = chatId;
    moveDraft(oldId, chatId);
    const { conversation } = state;
    if (conversation?.id === oldId) conversation.id = chatId;
    if (state.openId === oldId) state.openId = chatId;
  },
};

export function moveDraft(from, to) {
  const text = state.drafts.get(from);
  if (from === to || !text) return;
  state.drafts.delete(from);
  const there = state.drafts.get(to);
  state.drafts.set(to, there ? `${there}\n${text}` : text);
}

// ---- the sends

export const isMine = ({ by, isLocal }) => isLocal || by === state.session?.user;

/** The chats with something of this person that would be lost with them. */
export function chatsWithMine() {
  const sends = [...state.sends.values()].filter((send) => send.state !== 'sent' && isMine(send));
  return new Set([
    ...state.drafts.keys(),
    ...sends.map(({ chatId }) => chatId),
    ...(state.openId ? [state.openId] : []),
  ]);
}

/** Before the chats go away from the page. */
export function keepNames() {
  const { conversation } = state;
  const names = new Map();
  for (const id of chatsWithMine()) {
    const { name, number } =
      state.chats.get(id) ?? (conversation?.id === id ? conversation.chat : undefined) ?? state.names.get(id) ?? {};
    if (name || number) names.set(id, { name, number });
  }
  state.names = names;
}

/** Whether a message that the page has is this send, when nobody can say it any more. WhatsApp counts in whole seconds. */
const isAmong = (messages, send) =>
  messages.some(({ isMine, text, at }) => isMine && text === send.text && at > send.at - 1_000);

/**
 * The sends that the service has now. One that was on its way and is no longer there may have left, as when the service
 * starts again: only a person can say. Gives back the chats that have to be looked at to know it.
 */
export function takeSends(found, { chatId, messages } = {}) {
  const ids = new Set(found.map(({ id }) => id));
  const toLook = new Set();
  for (const send of [...state.sends.values()]) {
    if (ids.has(send.id) || send.isLocal || (chatId && send.chatId !== chatId)) continue;
    // The service can have started again, and then nobody took it away: its chat says which of the two.
    if (!chatId && isMine(send) && !state.chats.has(send.chatId)) continue;
    if (send.state !== 'sending') {
      if (chatId || send.state !== 'sent') state.sends.delete(send.id);
    } else if (!messages) toLook.add(send.chatId);
    else if (isAmong(messages, send)) state.sends.delete(send.id);
    else state.sends.set(send.id, { ...send, state: 'unknown', isLocal: true });
  }
  for (const send of found) state.sends.set(send.id, send);
  return [...toLook];
}

/** The ones that a chat has to show: what is sent is among the messages a moment later. */
export function sendsOf(chatId, messages) {
  const refs = new Set(messages.map(({ ref }) => ref));
  const isOver = ({ id, state: how, ref }) =>
    (how === 'sent' && refs.has(ref)) || state.again.get(id)?.state === 'taken';
  return oldestFirst([...state.sends.values()].filter((send) => send.chatId === chatId && !isOver(send)));
}

/** How a send is for who reads: the one that was sent again says how that went. */
export function viewOfSend(send) {
  const again = state.again.get(send.id);
  if (!again || again.state === 'taken') return send;
  if (again.state === 'unknown') return { ...send, state: 'unknown', error: undefined, retryAt: undefined };
  if (again.state === 'sending') return { ...send, isAgain: true };
  return { ...send, error: again.error, retryAt: again.retryAt };
}

/** The chats with something that did not go out: their id, to what the worst one is. */
export function unsentChats() {
  const found = new Map();
  for (const send of state.sends.values()) {
    if (state.again.get(send.id)?.state === 'taken') continue;
    const seen = viewOfSend(send);
    if (seen.state !== 'notSent' && seen.state !== 'unknown') continue;
    if (found.get(send.chatId)?.state !== 'unknown') found.set(send.chatId, seen);
  }
  return found;
}
