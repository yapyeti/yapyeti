// Loads the chats and the open conversation. An answer can be from a moment before the events that came while it was on its
// way, so those are kept, and applied again over it.
import { askJson } from './api.js';
import { changes, chatsWithMine, keepNames, moveDraft, takeSends, viewOfSend } from './changes.js';
import { say } from './dom.js';
import { isChatSeen, state, t, updateSoon } from './store.js';
import { nameOf, summary } from './words.js';

const MOST_CHATS = 1_000;
const MOST_PAGES = 10;
const MOST_TO_LOOK = 40;
const LOOK_MS = 500;
const TRY_AGAIN_S = [5, 10, 20, 30];
/** They go away by themselves, so it is asked again. */
const PASSING = ['noNetwork', 'busy', 'tooManyRequests', 'unreachable', 'failed'];

const ALL = ['crown', 'filters', 'rows', 'head', 'log', 'compose', 'empty', 'notices'];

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
  if (type === 'joined' && state.conversation?.id === data.chatId) void loadConversation();
  if (type === 'send' && ['notSent', 'unknown'].includes(data.state) && !state.chats.has(data.chatId)) lookSoon();
  updateSoon('filters', 'rows', 'empty', ...(type === 'chat' ? ['head', 'log'] : ['log', 'compose']));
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

/** Runs a question, puts its answer, and then what came meanwhile. */
async function over(asking, put) {
  const { session } = state;
  loading++;
  const from = late.length;
  try {
    const found = await asking();
    if (state.session !== session) return;
    put(found);
    for (const [type, data] of late.slice(from)) changes[type](data);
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
    await Promise.all([loadChats(), loadConversation()]);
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

/** As many chats as there were, so that nobody loses their place, and all at once. */
async function loadChats() {
  const wanted = Math.min(state.chats.size, MOST_CHATS);
  try {
    await over(
      async () => {
        let page = await askJson('chats');
        const { chats } = page;
        while (page.next && chats.length < wanted) {
          page = await askJson(`chats?after=${encodeURIComponent(page.next)}`);
          chats.push(...page.chats);
        }
        return { chats, next: page.next };
      },
      ({ chats, next }) => {
        keepNames();
        state.chats = new Map(chats.map((chat) => [chat.id, chat]));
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
      () => askJson(`chats?after=${encodeURIComponent(state.nextChats)}`),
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
    ? { id, chat: state.chats.get(id), messages: new Map(), next: null, isLoaded: false, problem: null }
    : null;
  if (id) void loadConversation();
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
  const chat = number && [...state.chats.values()].find((one) => one.number === number);
  const sends = [...state.sends.values()].filter(({ chatId }) => chatId === oldId);
  if (chat) {
    moveDraft(oldId, chat.id);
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
  for (const send of sends) {
    const { state: how, isAgain } = viewOfSend(send);
    state.sends.delete(send.id);
    // The one that went out in its place tells how that was.
    if (state.again.get(send.id)?.state === 'taken') continue;
    state.lost.push({ kind: how === 'notSent' && !isAgain ? 'lostDraft' : 'lostSend', name, text: send.text });
  }
}
