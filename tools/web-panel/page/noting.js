// The notes, as a person writes them. What is written stays here until the service says that it has it: an answer can be lost,
// the session can end, and another person can change or delete the same note meanwhile.
import { ask, askJson } from './api.js';
import { knownChat } from './changes.js';
import { say } from './dom.js';
import { take } from './load.js';
import { openChat, state, t, update } from './store.js';

export const MOST = 10_000;
const canSave = (one) => Boolean(one?.text.trim()) && one.text.trim().length <= MOST && !one.isSaving;

/** If there was a problem, it stays in `one` for the person. */
async function saving(one, chatId, asking) {
  Object.assign(one, { isSaving: true, problem: null });
  update('card');
  let isDone = false;
  const answer = async () => {
    try {
      const note = await asking();
      isDone = true;
      return { chatId, note };
    } catch (error) {
      // Another person was first: their text comes with the answer, and the page shows both.
      if (error.code !== 'changedBefore' || !error.now) throw error;
      return { chatId, note: error.now };
    } finally {
      one.isSaving = false;
    }
  };
  try {
    if ((await take('note', answer)) && isDone && one.kind !== 'delete') say(t().card.saved);
  } catch ({ code }) {
    if (code === 'noNote' && one.kind === 'edit') one.isGone = true;
    else if (code !== 'signedOut') one.problem = code;
  }
  update('card');
}

const post = (chatId, body, id = '') => askJson(`chats/${chatId}/notes${id && `/${id}`}`, { method: 'POST', body });

// ---- a new one

export function writeNew(chatId, text) {
  // Another text is another note: with the id of before, the service would give back that one.
  if (text) state.newNotes.set(chatId, { text });
  else state.newNotes.delete(chatId);
}

/** With the same `id` until its text changes: if the answer was lost, to press again does not save it twice. */
export async function saveNew(chatId) {
  const mine = state.newNotes.get(chatId);
  if (!canSave(mine)) return;
  mine.id ??= crypto.randomUUID();
  await saving(mine, chatId, () => post(chatId, { id: mine.id, text: mine.text.trim() }));
}

// ---- one that there was

/** `kind`: edit or delete. */
export function begin(kind, chatId, { id, version, text, at }) {
  state.edits.set(id, { kind, chatId, version, at, before: text, text });
  update('card');
}

export function stop(id) {
  state.edits.delete(id);
  update('card');
}

/** Before the answer is put, so that nobody is told of what they did. The person can be changing the note again by then. */
const closing = (id, edit, asking) => async () => {
  const note = await asking();
  if (state.edits.get(id) === edit) state.edits.delete(id);
  return note;
};

/** Over `version`, which is the one that the person had in front. */
export async function saveChange(id, version) {
  const edit = state.edits.get(id);
  if (!canSave(edit)) return;
  const { chatId } = edit;
  const text = edit.text.trim();
  if (text === edit.before && version === edit.version) return stop(id);
  await saving(
    edit,
    chatId,
    closing(id, edit, () => post(chatId, { text, version }, id)),
  );
}

/** What this person wrote, beside what the other one did. */
export async function saveAsNew(id) {
  const edit = state.edits.get(id);
  if (!canSave(edit)) return;
  const { chatId } = edit;
  const text = edit.text.trim();
  // Another text is another note, as with a new one.
  if (edit.newText !== text) Object.assign(edit, { newId: crypto.randomUUID(), newText: text });
  await saving(
    edit,
    chatId,
    closing(id, edit, () => post(chatId, { id: edit.newId, text })),
  );
}

export async function remove(id) {
  const one = state.edits.get(id);
  if (!one || one.isSaving) return;
  const { chatId, version } = one;
  const asking = async () => {
    await ask(`chats/${chatId}/notes/${id}?version=${version}`, { method: 'DELETE' });
    return { id, isDeleted: true };
  };
  await saving(one, chatId, closing(id, one, asking));
}

// ---- the labels, and all of a person

/** Gives back whether it was done. What went wrong goes to the notices, as with the rest of what is pressed. */
async function doing(work) {
  const { session } = state;
  try {
    state.problem = null;
    await work();
    return true;
  } catch ({ code }) {
    if (state.session === session) state.problem = code;
    return false;
  } finally {
    update('notices', 'card', 'rows');
  }
}

/** The service also tells the pages, but whoever presses sees it at once. */
const askLabel = (chatId, id, isOn) =>
  take('chat', async () => {
    const { labels } = await askJson(`chats/${chatId}/labels/${id}`, { method: isOn ? 'POST' : 'DELETE' });
    const chat = knownChat(chatId) ?? openChat();
    return chat?.id === chatId ? { ...chat, labels } : undefined;
  });

export const setLabel = (chatId, id, isOn) => doing(() => askLabel(chatId, id, isOn));

export const makeAndSet = (chatId, name) =>
  doing(async () => {
    const { id } = await askJson('labels', { method: 'POST', body: { name } });
    await askLabel(chatId, id, true);
  });

export const forgetAll = (chatId) =>
  doing(() =>
    take('forgotten', async () => {
      await ask(`chats/${chatId}/card`, { method: 'DELETE' });
      return { chatId };
    }),
  );
