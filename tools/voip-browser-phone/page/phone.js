// The page. What it knows is in `state`, and `render` paints it all: always as text, never as HTML.
import { Sound } from './sound.js';
import { TEXTS } from './texts.js';

const SIGNED_OUT = 4401;
const $ = (id) => document.getElementById(id);
const sound = new Sound(() => render());
/** The service says something every three seconds. Without it, the network was cut and the browser does not know yet. */
const SILENCE_MS = 8_000;
const MAX_BACKLOG_BYTES = 16_000; // half a second of voice: later than that, it is better lost

const state = {
  /** Undefined until the service says it; null without a session. */
  user: undefined,
  connected: false,
  wasConnected: false,
  line: 'connecting',
  /** `ok`, or what is missing: ask, denied, missing, busy or insecure. */
  microphone: window.isSecureContext && navigator.mediaDevices ? 'ask' : 'insecure',
  /** The calls that ring, by id. */
  rings: new Map(),
  /**
   * { own, state, direction, id, number, name, since, isMuted }. `own` is how the page and the service call it.
   * `microphone` is the first state: nobody has been called yet.
   */
  call: undefined,
  /** What happened with the last call: a function of the texts. */
  last: undefined,
  loginError: undefined,
  isSignOutFailed: false,
  isMicrophoneLost: false,
  language: readLanguage(),
};
let socket;
let retryMs = 1_000;
let wakeLock;
let heardAt = 0;
let callCount = 0;

function readLanguage() {
  let saved;
  try {
    saved = localStorage.getItem('language');
  } catch {
    // Without storage it is asked for each time.
  }
  return Object.hasOwn(TEXTS, saved ?? '') ? saved : /^es\b/i.test(navigator.language) ? 'es' : 'en';
}

const texts = () => TEXTS[state.language];
const shown = (number) => (number ? `+${number}` : undefined);
const clock = (ms) => {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  const [hours, minutes] = [Math.floor(seconds / 3_600), Math.floor(seconds / 60) % 60];
  const two = (value) => String(value).padStart(2, '0');
  return hours ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
};

// ---- painting

const put = (element, text = '') => {
  // Written only if it changes, or a screen reader would say it again.
  if (element.textContent !== text) element.textContent = text;
};
const show = (element, isShown) => (element.hidden = !isShown);

function render() {
  const t = texts();
  const { user, call, rings, line, last } = state;
  const [ring] = rings.values();
  const isIn = typeof user === 'string';
  const canTalk = state.microphone === 'ok';
  const isRinging = isIn && !call && !!ring;

  document.documentElement.lang = state.language;
  for (const element of document.querySelectorAll('[data-text]')) put(element, t[element.dataset.text]);
  put($('language'), t.otherLanguage);
  $('language').lang = state.language === 'es' ? 'en' : 'es';
  document.title = isRinging ? `☎ ${t.incoming}` : t.title;
  show($('logout'), isIn);

  show($('login'), user === null);
  put($('login-error'), state.loginError?.(t));

  const problem = !state.connected ? (state.wasConnected ? 'lost' : 'connecting') : line === 'ready' ? undefined : line;
  const notice = state.isSignOutFailed
    ? t.signOutFailed
    : state.isMicrophoneLost && call
      ? t.micLost
      : problem && t.line[problem];
  show($('notice'), !!notice && user !== null);
  put($('notice'), notice);

  // With the microphone allowed only the sound can be missing, and any call turns it on.
  show($('microphone'), isIn && !call && (!canTalk || !sound.isOn));
  const askFor = { ok: 'micSound', ask: 'micAsk', denied: 'micDenied', missing: 'micMissing', busy: 'micBusy' };
  put($('microphone-text'), t[askFor[state.microphone] ?? 'micInsecure']);
  put($('allow'), t[{ ok: 'micSoundButton', ask: 'micAllow' }[state.microphone] ?? 'micRetry']);
  show($('allow'), state.microphone !== 'insecure');

  show($('ring'), isRinging);
  put($('ring-number'), shown(ring?.number) ?? t.unknown);

  show($('call'), isIn && !!call);
  if (call) {
    put($('call-number'), shown(call.number) ?? t.unknown);
    // Whoever calls writes it: it can say anything, also a number.
    put($('call-name'), call.name && t.name(call.name));
    const isAnswering = call.state === 'calling' && call.direction === 'incoming';
    const isMuted = call.state === 'active' && call.isMuted;
    put($('call-state'), t.state[isMuted ? 'muted' : isAnswering ? 'answering' : call.state]);
    show($('call-time'), call.state === 'active');
    put($('call-time'), clock(Date.now() - call.since));
    show($('mute'), call.state === 'active');
    $('mute').setAttribute('aria-pressed', String(!!call.isMuted));
  } else {
    // Hidden is not gone: whoever comes in next could look for them.
    put($('call-number'));
    put($('call-name'));
  }

  show($('last'), isIn && !call && !isRinging && !!last);
  put($('last'), last?.(t));
  show($('dial'), isIn && !call && canTalk);
  $('place').disabled = !state.connected || line !== 'ready';

  sound.tone(isRinging ? 'ring' : call?.direction === 'outgoing' && call.state === 'ringing' ? 'ringback' : undefined);
  keepFocus();
}

/** Whoever uses the keyboard would go back to the top of the page when what they pressed goes away. */
function keepFocus() {
  const focused = document.activeElement;
  if (!focused || focused === document.body || focused.offsetParent) return;
  const next = ['user', 'call-state', 'last', 'number', 'allow'].map($).find((element) => element.offsetParent);
  next?.focus();
}

// ---- the session

async function post(path, body = {}) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return { status: response.status, wait: Number(response.headers.get('retry-after')), ...(await response.json()) };
}

async function start() {
  try {
    const { user } = await (await fetch('/session')).json();
    if (user) return enter(user);
    state.user = null;
  } catch {
    setTimeout(start, 2_000);
  }
  render();
}

function enter(user) {
  Object.assign(state, { user, loginError: undefined, isSignOutFailed: false, line: 'connecting' });
  void checkMicrophone();
  connect();
  render();
}

function leave() {
  endCall();
  state.rings.clear();
  Object.assign(state, { user: null, connected: false, wasConnected: false, last: undefined });
  render();
}

function connect() {
  const own = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/line`);
  own.binaryType = 'arraybuffer';
  socket = own;
  heardAt = Date.now();
  own.onopen = () => {
    heardAt = Date.now();
    retryMs = 1_000;
    Object.assign(state, { connected: true, wasConnected: true });
    render();
  };
  own.onmessage = ({ data }) => {
    if (socket !== own) return;
    heardAt = Date.now();
    if (typeof data !== 'string') return sound.play(data);
    const message = JSON.parse(data);
    if (!Object.hasOwn(onMessage, message.type)) return;
    onMessage[message.type](message);
    render();
  };
  own.onclose = ({ code }) => void lost(own, code);
}

/** The connection is over, or it is taken for over: with the network cut, the browser can take minutes to say it. */
async function lost(own, code) {
  if (socket !== own) return;
  socket = undefined;
  own.close();
  Object.assign(state, { connected: false, line: 'connecting' });
  state.rings.clear();
  if (code === SIGNED_OUT) return leave();
  if (state.call) finish('connection');
  render();
  await new Promise((resolve) => setTimeout(resolve, retryMs));
  retryMs = Math.min(retryMs * 2, 10_000);
  // A refused WebSocket does not say why: the session can be over. A proxy can answer something that is not JSON.
  const session = await fetch('/session', { signal: AbortSignal.timeout(5_000) })
    .then((response) => response.json())
    .catch(() => ({}));
  if (socket || !state.user) return;
  if (session.user === null) leave();
  else connect();
}

const isOpen = () => socket?.readyState === WebSocket.OPEN;
const ask = (message) => isOpen() && socket.send(JSON.stringify(message));
const sendVoice = (pcm) => isOpen() && socket.bufferedAmount < MAX_BACKLOG_BYTES && socket.send(pcm);

// ---- what the service says

const onMessage = {
  beat: () => undefined,
  line: ({ state: line }) => (state.line = line),
  ring({ id, number }) {
    state.rings.set(id, { id, number });
    // If the network is cut while it rings, nobody says how it ended, and the one before would come back.
    state.last = undefined;
  },
  ringEnd({ id, reason, number }) {
    state.rings.delete(id);
    if (reason === 'yours') return;
    // The microphone was still opening: nobody has answered.
    if (state.call?.id === id && state.call.state === 'microphone') endCall();
    if (!state.call && texts().ring[reason]) state.last = (t) => t.ring[reason](shown(number) ?? t.unknown);
  },
  call({ own, state: now, direction, number, name, reason }) {
    // What comes late from the one before.
    if (state.call?.own !== own) return;
    if (now === 'ended') return finish(reason);
    Object.assign(state.call, { state: now, direction, number, name });
    if (now === 'active') state.call.since = Date.now();
  },
};

// ---- calls

async function checkMicrophone() {
  if (state.microphone === 'insecure') return;
  try {
    const permission = await navigator.permissions.query({ name: 'microphone' });
    const read = () => {
      const now = { granted: 'ok', denied: 'denied' }[permission.state] ?? 'ask';
      // Some browsers ask each time. Once it was given, the button to call does not go away.
      if (now !== 'ask' || state.microphone !== 'ok') state.microphone = now;
      render();
    };
    permission.onchange = read;
    read();
  } catch {
    // Not every browser says it: then it is asked for.
  }
}

function microphoneProblem(error) {
  console.warn(error);
  return { NotAllowedError: 'denied', NotFoundError: 'missing', OverconstrainedError: 'missing' }[error.name] ?? 'busy';
}

async function allow() {
  try {
    // First, while the click still counts.
    const isOn = sound.turnOn();
    if (state.microphone !== 'ok') await sound.askMicrophone();
    await isOn;
    state.microphone = 'ok';
  } catch (error) {
    state.microphone = microphoneProblem(error);
  }
  render();
}

/** The microphone goes first: nobody should be called, or answered, without being able to speak. */
async function begin(call, request) {
  if (state.call) return;
  const own = { ...call, own: ++callCount, state: 'microphone' };
  const isWanted = () => state.call === own;
  state.call = own;
  Object.assign(state, { last: undefined, isMicrophoneLost: false, isSignOutFailed: false });
  render();
  try {
    const onLost = () => {
      state.isMicrophoneLost = true;
      render();
    };
    await sound.startCall(sendVoice, onLost, isWanted);
    state.microphone = 'ok';
    // They hung up meanwhile, or somebody else answered.
    if (!isWanted()) return render();
    ask({ ...request, own: own.own });
    void keepScreen();
  } catch (error) {
    if (!isWanted()) return;
    state.microphone = microphoneProblem(error);
    endCall();
  }
  render();
}

/** A mobile that locks its screen stops the page, and with it the call. The browser forgets it when the page is not seen. */
async function keepScreen() {
  const lock = await navigator.wakeLock?.request('screen').catch(() => undefined);
  releaseScreen();
  wakeLock = lock;
  if (!state.call) releaseScreen();
}

function releaseScreen() {
  void wakeLock?.release().catch(() => undefined);
  wakeLock = undefined;
}

function endCall() {
  state.call = undefined;
  sound.endCall();
  releaseScreen();
}

function finish(reason) {
  const { since } = state.call ?? {};
  const time = since ? ` · ${clock(Date.now() - since)}` : '';
  state.last = (t) => `${t.ended[reason] ?? t.ended.connection}${time}`;
  endCall();
}

// ---- buttons

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const [user, password] = [$('user').value, $('password').value];
  const button = event.target.querySelector('button');
  button.disabled = true;
  const result = await post('/login', { user, password }).catch(() => ({ status: 0 }));
  button.disabled = false;
  if (result.status === 200) {
    $('password').value = '';
    return enter(result.user);
  }
  const minutes = Math.max(1, Math.ceil(result.wait / 60));
  state.loginError = (t) =>
    result.status === 401 ? t.loginWrong : result.status === 429 ? t.loginWait(minutes) : t.loginFailed;
  render();
  $('password').focus();
});

$('logout').addEventListener('click', async () => {
  const { status } = await post('/logout').catch(() => ({ status: 0 }));
  if (status !== 200) {
    // The session goes on: whoever leaves this computer has to know.
    state.isSignOutFailed = true;
    return render();
  }
  const old = socket;
  socket = undefined;
  old?.close();
  leave();
});

$('language').addEventListener('click', () => {
  state.language = state.language === 'es' ? 'en' : 'es';
  try {
    localStorage.setItem('language', state.language);
  } catch {
    // It is only not remembered.
  }
  render();
});

$('allow').addEventListener('click', allow);

$('dial').addEventListener('submit', (event) => {
  event.preventDefault();
  const number = $('number').value.replace(/\D/g, '').replace(/^00/, '');
  const isWhole = /^[1-9]\d{4,14}$/.test(number);
  put($('number-error'), isWhole ? '' : texts().numberWrong);
  $('number').setAttribute('aria-invalid', String(!isWhole));
  if (isWhole) void begin({ direction: 'outgoing', number }, { type: 'dial', number });
});

$('answer').addEventListener('click', () => {
  const [ring] = state.rings.values();
  if (ring) void begin({ direction: 'incoming', ...ring }, { type: 'answer', id: ring.id });
});

$('decline').addEventListener('click', () => {
  const [ring] = state.rings.values();
  if (ring) ask({ type: 'decline', id: ring.id });
});

$('hangup').addEventListener('click', () => {
  // Without waiting for the service: the network can be cut.
  if (state.call) finish('you');
  ask({ type: 'hangup' });
  render();
});

$('mute').addEventListener('click', () => {
  if (!state.call) return;
  state.call.isMuted = !state.call.isMuted;
  sound.mute(state.call.isMuted);
  render();
});

window.addEventListener('beforeunload', (event) => {
  if (state.call) event.preventDefault();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  sound.wake();
  if (state.call) void keepScreen();
  render();
});
setInterval(() => socket && Date.now() - heardAt > SILENCE_MS && void lost(socket), 1_000);
setInterval(() => state.call?.state === 'active' && put($('call-time'), clock(Date.now() - state.call.since)), 500);

render();
void start();
