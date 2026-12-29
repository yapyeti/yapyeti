// What the page knows, and who paints each part of it. Nothing of this is kept when the tab is closed.
import { TEXTS } from './texts.js';

const chosen = () => {
  const asked = [localStorage.getItem('panel-language'), ...navigator.languages.map((one) => one.slice(0, 2))];
  return asked.find((one) => Object.hasOwn(TEXTS, one)) ?? Object.keys(TEXTS)[0];
};

/** What is of a person, and goes away when another one signs in. */
const ofSomebody = () => ({
  view: 'inbox', // inbox, connection, allowed (the settings of the calls), labels or about
  pane: 'list', // in a phone, what is seen of the inbox: list, chat or card
  openId: null,

  chats: new Map(),
  nextChats: null,
  areChatsLoaded: false,
  chatsProblem: null,
  moreChats: null, // loading, or the code of what went wrong
  /** `{ id, chat, messages, next, isLoaded, problem, older, readingFrom, hasFresh }` */
  conversation: null,
  /** What the team wrote of who is in the open chat: `{ id, notes, next, isDoubtful, isLoaded, problem, older }` */
  card: null,

  /** The ones that there are, by name, or nothing until they come. */
  labels: null,
  /** The one that is being made, renamed or deleted: `{ id, name, version, isDeleting, isSaving, problem }` */
  labelEdit: null,
  isChoosingLabel: false,
  /** What the service found among all the chats, with a label or a query: `{ chats, next, isLoaded, problem, more }` */
  found: null,

  /** The new note that is being written, by chat: `{ text, id, isSaving, problem }`. Its `id` is of when it was sent. */
  newNotes: new Map(),
  /** By note, what is being done with it: `{ kind, chatId, version, before, text, at, isGone, isSaving, problem }` */
  edits: new Map(),

  /** By id, of every chat. With `isLocal`, the service does not know it. */
  sends: new Map(),
  /** The ones that are being sent again: the id of the old one, to `{ id, state, error, retryAt }`. */
  again: new Map(),
  /** What each person was writing, by chat. */
  drafts: new Map(),
  /** What was written to a chat that can no longer be found: `{ kind, name, text }`. */
  lost: [],
  /** By id, the names and numbers of the chats with something of this person: another start of the service gives them other ids. */
  names: new Map(),
  /** Whether it has been asked if what was written can go away. */
  isAskedToLeave: false,

  /** The phone inside the panel, as the service says: `{ line, rings }`. Nothing if the panel has none. */
  phone: null,
  /** The call of this page: `{ own, direction, id, chat, number, state, since, isMuted, reason }`. Of a ring, only `ring`. */
  call: null,
  /** Why the microphone did not open the last time, as the phone names it. */
  microphone: null,
  /** By who called, the calls that nobody answered while the page was open: `{ chat, number, times, at }` */
  missed: new Map(),

  filter: 'all', // all, unread or unsent
  query: '',
  label: null,
  problem: null,
});

export const state = {
  language: chosen(),
  /** `{ user, role }` while somebody is in. Another object each time, to know the answers of before. */
  session: null,
  lastUser: '',
  loginNote: null, // expired or notClosed
  startProblem: false,
  /** The one with the service: opening, open, cut or replaced. */
  line: 'opening',
  /** The one of the service with YapYeti and WhatsApp: see “The state” in API.md. */
  status: null,
  about: null,
  isMenuOpen: false,
  ...ofSomebody(),
};

export const forget = () => Object.assign(state, ofSomebody());

export const t = () => TEXTS[state.language];
export const isOwner = () => state.session?.role === 'owner';
export const openChat = () => state.conversation?.chat;

/** What is on the wire is told in one word: what the sign of the booth shows. */
export function lineName() {
  const { line, status } = state;
  if (line === 'cut' || line === 'replaced') return 'offline';
  if (!status || status.yapyeti === 'checking') return 'checking';
  if (status.yapyeti !== 'ok') return 'noAnswer';
  return status.whatsapp ?? 'checking';
}
export const isWide = () => matchMedia('(min-width: 48rem)').matches;
/** Whether the open conversation is on the screen. */
export const isChatSeen = () => state.view === 'inbox' && (state.pane === 'chat' || isWide());
export const canSend = () => lineName() === 'connected' && state.status.sending !== 'stopped';

// ---- who paints each part

const painters = {};
export const register = (entries) => Object.assign(painters, entries);

/** Now, for what a person does: what follows can put the focus on it. */
export function update(...names) {
  for (const name of names.length ? names : Object.keys(painters)) painters[name]();
}

const waiting = new Set();
/** In a moment and all at once, for what comes by itself: sixty messages can come together. */
export function updateSoon(...names) {
  if (!waiting.size) setTimeout(paintWaiting, document.hidden ? 200 : 16);
  for (const name of names) waiting.add(name);
}
function paintWaiting() {
  const names = [...waiting];
  waiting.clear();
  update(...names);
}
