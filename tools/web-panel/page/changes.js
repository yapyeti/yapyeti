// What an event changes in what the page knows. Each one can be applied twice, and gives the same.
import { state } from './store.js';

/** Somebody with a card can have no message. */
const byNew = (a, b) => (b.at ?? 0) - (a.at ?? 0) || (a.id < b.id ? 1 : -1);
export const newestFirst = (rows) => [...rows].sort(byNew);
export const oldestFirst = (rows) => [...rows].sort((a, b) => byNew(b, a));

/** The moment that a cursor of the service names: what is older is not loaded yet. */
const timeOf = (cursor) => Number(cursor.split('.')[0]);
export const knownChat = (id) => state.chats.get(id) ?? state.found?.chats.get(id);

export const changes = {
  chat(given) {
    // The service forgets the chats before it reads them again. Then only what the team wrote is known, and that is new.
    const known = knownChat(given.id);
    const chat = !given.at && known?.at ? { ...known, labels: given.labels } : given;
    // An old one, of which only its labels changed, would be out of its place: the ones between are not loaded.
    const isInReach = chat.at && !(state.nextChats && chat.at <= timeOf(state.nextChats));
    if (state.chats.has(chat.id) || isInReach) state.chats.set(chat.id, chat);
    state.found?.chats.set(chat.id, chat);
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

  labels({ labels }) {
    state.labels = labels;
    const { labelEdit: edit } = state;
    if (!edit?.id || labels.some(({ id }) => id === edit.id)) return;
    // Another person deleted it. The name that this one was writing can still be the one of a new label.
    state.labelEdit = edit.isDeleting ? null : { name: edit.name, problem: 'noLabel' };
  },

  note({ chatId, note }) {
    seeNote(note);
    const { card } = state;
    if (card?.id !== chatId) return;
    if (note.isDeleted) return void card.notes.delete(note.id);
    const known = card.notes.get(note.id);
    if (known?.version > note.version) return;
    // An old one would be out of its place, but whoever is changing it has to see how it is.
    const isBelow = card.next && note.at < timeOf(card.next);
    if (known || !isBelow || state.edits.has(note.id)) card.notes.set(note.id, note);
  },

  /** An owner deleted all of a person. What this one was writing is still theirs. */
  forgotten({ chatId }) {
    for (const [id, { chatId: of }] of state.edits)
      if (of === chatId) changes.note({ chatId, note: { id, isDeleted: true } });
    if (state.card?.id === chatId) Object.assign(state.card, { notes: new Map(), next: null });
  },

  /** Two chats were the same person. What was being written, and sent, goes with the one that stays. */
  joined({ chatId, oldId }) {
    state.chats.delete(oldId);
    for (const send of state.sends.values()) if (send.chatId === oldId) send.chatId = chatId;
    moveDraft(oldId, chatId);
    moveNotes(oldId, chatId);
    const { conversation, card } = state;
    state.found?.chats.delete(oldId);
    if (conversation?.id === oldId) conversation.id = chatId;
    if (card?.id === oldId) card.id = chatId;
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

export function moveNotes(from, to) {
  if (from === to) return;
  for (const edit of state.edits.values()) if (edit.chatId === from) edit.chatId = to;
  const mine = state.newNotes.get(from);
  if (!mine) return;
  state.newNotes.delete(from);
  const there = state.newNotes.get(to);
  state.newNotes.set(to, there ? { text: `${there.text}\n${mine.text}` } : mine);
}

/** The notes of a person, as the service has them now. Another one can have changed some while nobody told it. */
export function takeNotes(card, { notes, next, isDoubtful }) {
  const found = new Map(notes.map((note) => [note.id, note]));
  Object.assign(card, { notes: found, next, isDoubtful, isLoaded: true, older: null });
  for (const note of notes) seeNote(note);
}

/** Or deleted. Only with what came meanwhile: a note newer than the answer is not in it either. */
export function seeMissing({ id: of, notes, next }) {
  for (const [id, { chatId, at }] of state.edits)
    if (chatId === of && !notes.has(id) && !(next && at <= timeOf(next))) seeNote({ id, isDeleted: true });
}

/** What a note says of what this person is writing. The answer of a save can be lost, or come after this. */
function seeNote({ id, isDeleted, version, text }) {
  for (const [chatId, mine] of state.newNotes) if (mine.id === id) state.newNotes.delete(chatId);
  for (const [other, { newId, newText, text: now }] of state.edits)
    if (newId === id && newText === now.trim()) state.edits.delete(other);
  const edit = state.edits.get(id);
  if (!edit) return;
  if (isDeleted && isWritten(edit)) return void (edit.isGone = true);
  if (isDeleted || (edit.kind === 'edit' && version > edit.version && text === edit.text.trim()))
    return void state.edits.delete(id);
  if (version <= edit.version || isWritten(edit)) return;
  // Who was going to delete it has not read what it says now.
  if (edit.kind === 'delete') edit.kind = 'changed';
  else if (edit.kind === 'edit') Object.assign(edit, { version, text, before: text });
}

/** Whether there is something of this person in it. */
export const isWritten = ({ kind, text, before }) => kind === 'edit' && text.trim() !== before;
/** Whether another person changed the note while this one was writing. */
export const isClash = (edit, { version }) => edit.kind === 'edit' && !edit.isSaving && version > edit.version;

// ---- the sends

export const isMine = ({ by, isLocal }) => isLocal || by === state.session?.user;

/** The chats with something of this person that would be lost with them. */
export function chatsWithMine() {
  const sends = [...state.sends.values()].filter((send) => send.state !== 'sent' && isMine(send));
  return new Set([
    ...state.drafts.keys(),
    ...state.newNotes.keys(),
    ...[...state.edits.values()].filter(isWritten).map(({ chatId }) => chatId),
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
      knownChat(id) ?? (conversation?.id === id ? conversation.chat : undefined) ?? state.names.get(id) ?? {};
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
