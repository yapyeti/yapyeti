// Who is in. When the session ends by itself, what was being written stays for the same person; for another one, nothing does.
import { askJson, post, whenSignedOut } from './api.js';
import { apply, loadAll } from './load.js';
import { hangUp, listen, listenAgain } from './live.js';
import { dropCall, forgetRings, hearPhone } from './phone.js';
import { startAgain } from './routes.js';
import { isMine, isWritten, keepNames } from './changes.js';
import { byKey, hush } from './dom.js';
import { forget, state, update, updateSoon } from './store.js';

const START_AGAIN_MS = 5_000;
const LEAVE_MS = 8_000;

export async function start() {
  try {
    const { user, role } = await askJson('session');
    state.startProblem = false;
    if (user) enter({ user, role });
    else update();
  } catch {
    state.startProblem = true;
    update();
    setTimeout(start, START_AGAIN_MS);
  }
  document.documentElement.dataset.ready = '';
}

/** The tabs of a browser have one session between them: if another person signs in, all of them are of that person. */
const tabs = new BroadcastChannel('panel');
tabs.addEventListener('message', ({ data }) => (data.isOut ? signedOut() : becomes(data)));

function becomes({ user, role }) {
  const { session, lastUser } = state;
  if (!session && user && lastUser && user !== lastUser) {
    // What the one before was writing here was waiting for that person.
    forget();
    startAgain();
    update();
  }
  if (!session || !user || (user === session.user && role === session.role)) return false;
  hangUp();
  hush();
  enter({ user, role });
  return true;
}

/** Throws the Problem, for the form to say it. */
export async function signIn(user, password) {
  const session = await askJson('login', { method: 'POST', body: { user, password } });
  enter(session);
  tabs.postMessage({ user: session.user, role: session.role });
  const field = byKey('write');
  (field.offsetWidth ? field : byKey('brand'))?.focus();
}

function enter({ user, role }) {
  dropCall();
  if (state.lastUser && state.lastUser !== user) {
    forget();
    startAgain();
  }
  Object.assign(state, { session: { user, role }, lastUser: user, loginNote: null, line: 'opening', status: null });
  update();
  listen({ event: onEvent, line: onLine });
  void loadAbout();
}

let isLeaving = false;

/** What the person wrote and did not send goes away with them, so that is asked first. */
export function askToLeave() {
  const { drafts, newNotes, edits, lost, sends } = state;
  const isLost =
    drafts.size ||
    newNotes.size ||
    lost.length ||
    [...edits.values()].some(isWritten) ||
    [...sends.values()].some(({ isLocal }) => isLocal);
  if (!isLost) return void signOut();
  state.isAskedToLeave = true;
  update('notices');
  byKey('stay')?.focus();
}

export async function signOut() {
  isLeaving = true;
  const code = await post('logout', {}, { timeout: LEAVE_MS }).then(
    () => null,
    (error) => error.code,
  );
  // Also if the service did not answer: who leaves does not leave the chats on the screen.
  leave();
  forget();
  startAgain();
  // The service does not tell the ones that it stopped because there were too many.
  tabs.postMessage({ isOut: true });
  state.loginNote = code && code !== 'signedOut' ? 'notClosed' : null;
  isLeaving = false;
  update();
  byKey('user')?.focus();
}

/** The session is over: the chats go away from the page, and what was being written waits for the same person. */
function leave() {
  if (!state.session) return;
  hangUp();
  dropCall();
  hush();
  keepNames();
  // The service forgets them if it starts again. If it did not, it says how they are.
  const own = [...state.sends].filter(([, send]) => send.state !== 'sent' && isMine(send));
  const { drafts, newNotes, edits, lost, openId, view, pane, names, again, missed } = state;
  forget();
  Object.assign(state, { session: null, loginNote: 'expired', isMenuOpen: false, about: null });
  Object.assign(state, {
    drafts,
    newNotes,
    edits,
    lost,
    openId,
    view,
    pane,
    names,
    sends: new Map(own),
    again,
    missed,
  });
  if (!openId) return;
  state.conversation = { id: openId, messages: new Map(), next: null, isLoaded: false, problem: null };
  state.card = { id: openId, notes: new Map(), next: null, isLoaded: false, problem: null };
}

export function signedOut() {
  if (!state.session || isLeaving) return;
  leave();
  update();
  byKey('password')?.focus();
}
whenSignedOut(signedOut);

// ---- what the service says

function onLine(name) {
  if (state.line === name) return;
  state.line = name;
  if (name === 'cut' || name === 'replaced') forgetRings();
  updateSoon('crown', 'notices', 'head', 'log', 'compose', 'call', 'card', 'page');
}

/** After a cut, the session of the browser can be the one of another person. */
async function onReady() {
  const { session } = state;
  const found = await askJson('session').catch(() => ({}));
  if (state.session === session && !becomes(found)) await loadAll();
}

function onEvent(type, data) {
  if (type === 'ready') return void onReady();
  if (type === 'reload') return void loadAll();
  if (type === 'signedOut') return signedOut();
  if (type === 'replaced') return onLine('replaced');
  if (type === 'phone' || type === 'ringEnd') return hearPhone(type, data);
  if (type !== 'status') return apply(type, data);
  state.status = data;
  updateSoon('crown', 'notices', 'head', 'log', 'compose', 'card', 'empty', 'page');
}

export function useHere() {
  onLine('opening');
  listenAgain();
}
addEventListener('online', () => state.session && state.line === 'cut' && listenAgain());

export async function loadAbout() {
  const { session } = state;
  try {
    const about = await askJson('about');
    if (state.session === session) state.about = about;
  } catch {
    // the notice of the license is on the page all the same
  }
  updateSoon('crown', 'notices', 'page');
}
