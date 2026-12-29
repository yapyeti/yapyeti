// Loads the chats and the open conversation. An answer can be from a moment before the events that came while it was on its
// way, so those are kept, and applied again over it.
import { askJson } from './api.js';
import {
  changes,
  chatsWithMine,
  isClash,
  isWritten,
  keepNames,
  knownChat,
  moveDraft,
  moveNotes,
  seeMissing,
  takeNotes,
  takeSends,
  viewOfSend,
} from './changes.js';
import { say } from './dom.js';
import { isChatSeen, openChat, state, t, updateSoon } from './store.js';
import { nameOf, summary } from './words.js';

const MOST_CHATS = 1_000;
const MOST_PAGES = 10;
const MOST_TO_LOOK = 40;
const LOOK_MS = 500;
const TRY_AGAIN_S = [5, 10, 20, 30];
/** They go away by themselves, so it is asked again. */
const PASSING = ['noNetwork', 'busy', 'tooManyRequests', 'unreachable', 'failed'];

const ALL = ['crown', 'filters', 'rows', 'head', 'log', 'compose', 'card', 'empty', 'notices', 'page'];
/** What each event can change on the screen, besides the list. */
const PARTS = {
  chat: ['head', 'log', 'compose', 'card'],
  note: ['card'],
  forgotten: ['card'],
  labels: ['card', 'page'],
  joined: ALL,
};

// ---- the events, also over what loads

let loading = 0;
const late = [];

/** An event of the service, or an answer that says the same. */
export function apply(type, data) {
  if (loading) late.push([type, data]);
  const { conversation } = state;
  const isNew = type === 'message' && conversation?.id === data.chatId && isNewIn(conversation, data.message);
  changes[type](data);
  if (isNew && conversation.isLoaded) announce(conversation, data.message);
  if (type === 'joined' && state.conversation?.id === data.chatId) {
    void loadConversation();
    void loadCard();
  }
  if (type === 'labels') checkLabel();
  if (type === 'note') tellClash(data.note);
  if (type === 'send' && ['notSent', 'unknown'].includes(data.state) && !state.chats.has(data.chatId)) lookSoon();
  show(type);
}
const show = (type) => updateSoon('filters', 'rows', 'empty', ...(PARTS[type] ?? ['log', 'compose']));

/** The answer to what this person did, as the event that the rest get. One that came before can be newer, so it goes over. */
export async function take(type, asking) {
  const isPut = await over(asking, (data) => {
    if (!data) return;
    changes[type](data);
    if (type === 'note') tellClash(data.note);
  });
  show(type);
  return isPut;
}

/** Whoever is writing does not look at what changes above. */
function tellClash(note) {
  const edit = state.edits.get(note.id);
  if (!edit || edit.chatId !== state.card?.id) return;
  const { card: texts } = t();
  if (edit.isGone) say(texts.gone);
  else if (isClash(edit, note)) say(texts.clash(note.changedBy ?? note.by));
}

/** An event also comes when a message is edited, deleted or read, and for old ones that came late. */
function isNewIn({ messages }, { id, at }) {
  if (messages.has(id)) return false;
  const newest = Math.max(0, ...[...messages.values()].map((message) => message.at));
  return at > newest - 60_000;
}

function announce(conversation, message) {
  if (message.type === 'reaction') return;
  conversation.hasFresh = true; // the log takes it away if its end is on the screen
  if (message.isMine || !isChatSeen()) return;
  const who = message.author ?? conversation.chat;
  say(t().chat.newMessage(nameOf(who), summary(message).slice(0, 300)));
}

/** Runs a question, puts its answer, and then what came meanwhile. @returns whether it was put */
async function over(asking, put) {
  const { session } = state;
  loading++;
  const from = late.length;
  try {
    const found = await asking();
    if (state.session !== session) return false;
    put(found);
    for (const [type, data] of late.slice(from)) changes[type](data);
    return true;
  } finally {
    if (!--loading) late.length = 0;
  }
}

// ---- everything, when the service says that nothing will be missed from now on

let isRunning = false;
let isDue = false;
let nextTry;
let tries = 0;
/** Not the same for each tab: all of them at once would be refused again, as a person has a limit for all of theirs. */
const waitFor = ({ retryAfter = 0 }) =>
  Math.max(retryAfter, TRY_AGAIN_S[Math.min(tries++, TRY_AGAIN_S.length - 1)]) * (1 + Math.random()) * 1_000;

export async function loadAll() {
  clearTimeout(nextTry);
  if (!state.session) return;
  if (isRunning) return void (isDue = true);
  isRunning = true;
  const { session } = state;
  try {
    await Promise.all([loadChats(), loadConversation(), loadCard(), loadLabels(), search(sizeOf(state.found))]);
    if (state.session === session) await loadSends();
    tries = 0;
  } catch (error) {
    if (state.session === session && PASSING.includes(error.code)) nextTry = setTimeout(loadAll, waitFor(error));
  } finally {
    isRunning = false;
    updateSoon(...ALL);
  }
  if (!isDue) return;
  isDue = false;
  await loadAll();
}

const sizeOf = (list) => Math.min(list?.chats.size ?? 0, MOST_CHATS);

/** As many chats as there were, so that nobody loses their place, and all at once. */
async function pagesOf(ask, most) {
  let page = await ask();
  const { chats } = page;
  while (page.next && chats.length < most) {
    page = await ask(page.next);
    chats.push(...page.chats);
  }
  return { chats, next: page.next };
}

const askChats = (after) => askJson(after ? `chats?after=${encodeURIComponent(after)}` : 'chats');

async function loadChats() {
  const most = sizeOf(state);
  try {
    await over(
      () => pagesOf(askChats, most),
      ({ chats, next }) => {
        keepNames();
        state.chats = new Map(chats.map((chat) => [chat.id, chat]));
        // The ones of before can have other ids now, and they are being asked for again.
        if (state.found && !state.found.isLoaded) state.found.chats = new Map();
        Object.assign(state, { nextChats: next, areChatsLoaded: true, chatsProblem: null, moreChats: null });
      },
    );
  } catch (error) {
    state.chatsProblem = error.code;
    throw error;
  } finally {
    updateSoon(...ALL);
  }
}

export async function loadMoreChats() {
  if (state.moreChats === 'loading' || !state.nextChats) return;
  state.moreChats = 'loading';
  updateSoon('rows');
  try {
    await over(
      () => askChats(state.nextChats),
      ({ chats, next }) => {
        for (const chat of chats) state.chats.set(chat.id, chat);
        Object.assign(state, { nextChats: next, moreChats: null });
      },
    );
  } catch (error) {
    state.moreChats = error.code;
  }
  updateSoon('filters', 'rows');
}

// ---- to find somebody

const TYPING_MS = 250;
let stopSearch;
let nextSearch;

const find = (body, signal) => askJson('search', { method: 'POST', body, signal });
const findWanted = (after, signal) => {
  const { label, query } = state;
  return find({ label: label ?? undefined, query: query.trim() || undefined, after }, signal);
};

/** While somebody types, not with each letter. What the page has already is seen at once. */
export function searchSoon() {
  startSearch();
  if (state.found) nextSearch = setTimeout(search, TYPING_MS);
}

/** What was found before stays until the answer: the list shows only what matches. */
function startSearch() {
  clearTimeout(nextSearch);
  stopSearch?.abort();
  const isAsked = state.label || state.query.trim();
  const chats = state.found?.chats ?? new Map();
  state.found = isAsked ? { chats, next: null, isLoaded: false, problem: null, more: null } : null;
}

/** By label, name or number, among all the chats that the service knows. */
export async function search(most = 0) {
  startSearch();
  updateSoon('rows');
  const { found } = state;
  if (!found) return;
  const stop = new AbortController();
  stopSearch = stop;
  try {
    await over(
      () => pagesOf((after) => findWanted(after, stop.signal), most),
      ({ chats, next }) => {
        if (state.found !== found) return;
        Object.assign(found, { chats: new Map(chats.map((chat) => [chat.id, chat])), next, isLoaded: true });
      },
    );
  } catch (error) {
    if (error.code !== 'gone') found.problem = error.code;
  }
  updateSoon('rows');
}

export async function loadMoreFound() {
  const { found } = state;
  if (found.more === 'loading' || !found.next) return;
  found.more = 'loading';
  updateSoon('rows');
  try {
    await over(
      () => findWanted(found.next),
      ({ chats, next }) => {
        for (const chat of chats) found.chats.set(chat.id, chat);
        Object.assign(found, { next, more: null });
      },
    );
  } catch (error) {
    found.more = error.code;
  }
  updateSoon('rows');
}

/** The label that somebody looks for can be deleted by another person. */
function checkLabel() {
  if (!state.label || state.labels.some(({ id }) => id === state.label)) return;
  state.label = null;
  void search();
}

// ---- the labels, and the card of who is in the open chat

export const loadLabels = () =>
  over(
    () => askJson('labels'),
    (found) => {
      changes.labels(found);
      checkLabel();
    },
  );

let stopCard;

const emptyCard = (id) => ({ id, notes: new Map(), next: null, isLoaded: false, problem: null });

/** As many notes as there were, so that nobody loses their place. */
export async function loadCard() {
  const { card } = state;
  stopCard?.abort();
  // The page says of a group that it has none.
  if (!card || openChat()?.isGroup) return;
  const stop = new AbortController();
  stopCard = stop;
  card.problem = null;
  try {
    const isTaken = await over(
      async () => {
        const ask = (query = '') => askJson(`chats/${card.id}/card${query}`, { signal: stop.signal });
        const first = await ask();
        let { notes, next } = first;
        for (let page = 1; next && notes.length < card.notes.size && page < MOST_PAGES; page++) {
          const older = await ask(`?before=${next}`);
          notes = [...notes, ...older.notes];
          next = older.next;
        }
        return { ...first, notes, next };
      },
      (found) => takeNotes(card, found),
    );
    if (isTaken) seeMissing(card);
  } catch (error) {
    // Of a chat that was not in the list, only the service knew that it is a group.
    if (error.code !== 'gone' && error.code !== 'onlyPeople') card.problem = error.code;
  }
  updateSoon('card');
}

export async function loadOlderNotes() {
  const { card } = state;
  if (!card?.next || card.older === 'loading') return;
  card.older = 'loading';
  updateSoon('card');
  try {
    await over(
      () => askJson(`chats/${card.id}/card?before=${card.next}`),
      ({ notes, next }) => {
        for (const note of notes) card.notes.set(note.id, note);
        Object.assign(card, { next, older: null });
      },
    );
  } catch (error) {
    card.older = error.code;
  }
  updateSoon('card');
}

// ---- the sends of every chat

async function loadSends() {
  let toLook;
  await over(
    () => askJson('sends'),
    ({ sends }) => (toLook = takeSends(sends)),
  );
  const mine = [...chatsWithMine()].filter((id) => !state.chats.has(id));
  await lookAt([...new Set([...(toLook ?? []), ...chatsAway(), ...mine])]);
}

/** The chats that are not among the loaded ones, and have something that did not end. */
const chatsAway = () => [
  ...new Set(
    [...state.sends.values()]
      .filter(({ chatId, state: how }) => how !== 'sent' && !state.chats.has(chatId))
      .map(({ chatId }) => chatId),
  ),
];

let nextLook;
/** What did not go out has to be in the list, for who looks for it. All at once: a cut can stop three hundred. */
function lookSoon() {
  clearTimeout(nextLook);
  nextLook = setTimeout(lookForAway, LOOK_MS);
}

async function lookForAway() {
  // A load looks for them too. Before the first one, nothing says yet which chat is which.
  if (!state.session || !state.areChatsLoaded) return;
  if (isRunning) return lookSoon();
  const { session } = state;
  const away = chatsAway();
  try {
    await lookAt(away);
    // Only while it is of some use: one that cannot be loaded would be asked for without end.
    if (state.session === session && chatsAway().length < away.length) lookSoon();
  } catch (error) {
    clearTimeout(nextLook);
    if (state.session === session) nextLook = setTimeout(lookForAway, waitFor(error));
  }
  updateSoon(...ALL);
}

/**
 * If the service started again, each chat has another id: what a person was writing, and what did not go out, goes to the chat
 * with the same number. It is not known only from the first chats: one that is not among them can be further down.
 */
async function lookAt(ids) {
  const { session } = state;
  for (const id of ids.slice(0, MOST_TO_LOOK)) {
    const code = await look(id).then(
      () => undefined,
      (error) => {
        if (PASSING.includes(error.code)) throw error;
        return error.code;
      },
    );
    if (state.session !== session) return;
    if (code === 'noChat') await moveTo(id);
  }
}

/** A chat that is not among the loaded ones, or whose sends are not clear. */
async function look(id) {
  await over(
    () => askJson(`chats/${id}/messages`),
    (found) => takeConversation(id, found),
  );
}

function takeConversation(id, { chat, messages, sends }) {
  // The service can know by now that it is the chat of somebody that has another one.
  if (chat.id !== id) changes.joined({ chatId: chat.id, oldId: id });
  state.chats.set(chat.id, chat);
  takeSends(sends, { chatId: chat.id, messages });
}

// ---- a conversation

let stopLoading;
let nextLoad;

/** The chat that is open, or none. Its messages come later. */
export function openConversation(id) {
  if (state.conversation?.id === id) return;
  stopLoading?.abort();
  state.openId = id;
  state.conversation = id
    ? { id, chat: knownChat(id), messages: new Map(), next: null, isLoaded: false, problem: null }
    : null;
  state.card = id ? emptyCard(id) : null;
  if (!id) return;
  void loadConversation();
  void loadCard();
}

/** From the newest message back to the ones that are on the screen, all at once. */
export async function loadConversation() {
  const { conversation } = state;
  clearTimeout(nextLoad);
  if (!conversation) return;
  stopLoading?.abort();
  const stop = new AbortController();
  stopLoading = stop;
  conversation.problem = null;
  try {
    await over(
      async () => {
        const ask = (before = '') =>
          askJson(`chats/${conversation.id}/messages${before && `?before=${before}`}`, { signal: stop.signal });
        const first = await ask();
        const messages = [...first.messages];
        let { next } = first;
        const isFar = () => conversation.readingFrom && messages.at(-1)?.at > conversation.readingFrom;
        for (let page = 1; next && isFar() && page < MOST_PAGES; page++) {
          const older = await ask(next);
          messages.push(...older.messages);
          next = older.next;
        }
        return { ...first, messages, next };
      },
      (found) => {
        if (state.conversation !== conversation || stop.signal.aborted) return;
        takeConversation(conversation.id, found);
        const messages = new Map(found.messages.map((message) => [message.id, message]));
        Object.assign(conversation, { chat: found.chat, messages, next: found.next, isLoaded: true, older: null });
      },
    );
  } catch (error) {
    if (error.code === 'gone' || state.conversation !== conversation) return;
    conversation.problem = error.code;
    if (conversation.isLoaded && PASSING.includes(error.code)) nextLoad = setTimeout(loadConversation, waitFor(error));
  } finally {
    updateSoon(...ALL);
  }
}

export async function loadOlder() {
  const { conversation } = state;
  if (!conversation?.next || conversation.older === 'loading') return;
  conversation.older = 'loading';
  updateSoon('log');
  try {
    await over(
      () => askJson(`chats/${conversation.id}/messages?before=${conversation.next}`),
      ({ messages, next }) => {
        for (const message of messages) conversation.messages.set(message.id, message);
        Object.assign(conversation, { next, older: null });
      },
    );
  } catch (error) {
    conversation.older = error.code;
  }
  updateSoon('log');
}

// ---- a chat that is no longer there

/** To the chat with the same number, and to no other one: with a name alone it could go to somebody else. */
async function moveTo(oldId) {
  const { name, number } = state.names.get(oldId) ?? {};
  const hasNumber = (one) => one.number === number;
  // Somebody of long ago is not among the loaded ones.
  const chat =
    number && ([...state.chats.values()].find(hasNumber) ?? (await find({ query: number })).chats.find(hasNumber));
  const sends = [...state.sends.values()].filter(({ chatId }) => chatId === oldId);
  if (chat) {
    moveDraft(oldId, chat.id);
    moveNotes(oldId, chat.id);
    // The service forgot the ones that it had. One that was on its way can be among the messages.
    for (const send of sends)
      state.sends.set(send.id, { ...send, chatId: chat.id, isLocal: send.isLocal || send.state !== 'sending' });
    if (sends.some(({ state: how, isLocal }) => how === 'sending' && !isLocal)) await look(chat.id);
  } else giveBack(oldId, nameOf({ name, number }), sends);
  state.names.delete(oldId);
  if (state.openId !== oldId) return;
  // Without a chat, a phone would be left with nothing on the screen.
  if (!chat) state.pane = 'list';
  openConversation(chat?.id ?? null);
}

/** The person gets the text back, to do what they want with it. */
function giveBack(id, name, sends) {
  const text = state.drafts.get(id);
  if (text) state.lost.push({ kind: 'lostDraft', name, text });
  state.drafts.delete(id);
  const mine = [...state.edits].filter(([, edit]) => edit.chatId === id);
  const notes = [state.newNotes.get(id), ...mine.map(([, edit]) => edit).filter(isWritten)].filter(Boolean);
  for (const note of notes) state.lost.push({ kind: 'lostNote', name, text: note.text });
  state.newNotes.delete(id);
  for (const [noteId] of mine) state.edits.delete(noteId);
  for (const send of sends) {
    const { state: how, isAgain } = viewOfSend(send);
    state.sends.delete(send.id);
    // The one that went out in its place tells how that was.
    if (state.again.get(send.id)?.state === 'taken') continue;
    state.lost.push({ kind: how === 'notSent' && !isAgain ? 'lostDraft' : 'lostSend', name, text: send.text });
  }
}
