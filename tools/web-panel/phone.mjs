// The phone of tools/voip-browser-phone, inside the panel.
//
// That service goes on making the calls, with its limits, and the panel is one more of its users: the password stays here. The
// panel has one connection with it to know who calls, while there is a page open, and tells all the pages with the events
// that they already have. A page only opens a line of its own for a call, and of what goes through it only how the call goes is
// read here.
import http from 'node:http';
import https from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';

import { Frames } from './frames.mjs';
import { Refusal } from './refusal.mjs';

const ASK_TIMEOUT_MS = 5_000;
/** The phone says something every three seconds. */
const SILENT_MS = 10_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** The phone stops an address after ten wrong passwords in a quarter of an hour. */
const WRONG_PASSWORD_MS = 5 * 60_000;
const CLOSE_MS = 2_000;
/** To load a page again is to leave and to enter. */
const LEAVE_MS = 5_000;
/** The phone takes ten connections from a user: the one that listens always has its place. */
const MAX_LINES = 8;
const MAX_LINES_PER_PERSON = 3;
/** To call or to answer, and to hang up. The phone counts them all as of one user, and cuts who sends more. */
const MAX_LINE_TEXTS = 2;
/** The page asks for its call as soon as it has the line, and leaves it when the call ends. */
const IDLE_LINE_MS = 5_000;
const MAX_RINGS = 20;
const DECLINE_AGAIN_MS = 5_000;
/** An answer that YapYeti refuses rings again at once, if whoever calls is still there. */
const RING_AGAIN_MS = 2_000;
/** How an answer ends when it was not whoever called who gave up. */
const NOT_MISSED = ['you', 'elsewhere'];
const LINE_STATES = ['connecting', 'ready', 'disabled', 'offline', 'noConnector', 'unreachable', 'refused'];

/** Why the phone cannot be used, as the pages are told. */
class NoPhone extends Error {
  constructor(line, status) {
    super(line);
    Object.assign(this, { line, status });
  }
}

const cookieOf = (res) => res.headers.getSetCookie()[0]?.split(';')[0];
const numberIn = (value) => (/^[1-9]\d{4,14}$/.test(value) ? value : undefined);

const messageIn = (text) => {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
};

/** The line of a page, for a call. The session has it with its pages, so to sign out hangs up. */
class Tunnel {
  /** The session waits for it to end. */
  call = false;
  #fromPage = new Frames();
  #fromPhone = new Frames((text) => this.#hear(messageIn(text)));
  #idle;
  /** The one that this page is answering, until they talk. */
  #ring;

  /** `onCall(direction)`, when there is a call on it, and `onMissed(id)`, when whoever called did not get to talk. */
  constructor(session, tcp, { onCall, onMissed, onClose }) {
    Object.assign(this, { session, tcp, onCall, onMissed });
    session.pages.add(this);
    tcp.once('close', () => {
      session.pages.delete(this);
      clearTimeout(this.#idle);
      this.far?.destroySoon();
      setTimeout(() => this.far?.destroy(), CLOSE_MS).unref();
      onClose();
    });
  }

  /** From here on, what one side says goes to the other as it comes. */
  join(far, { accept, head, farHead }) {
    this.far = far;
    const { tcp } = this;
    far.on('error', () => far.destroy());
    far.once('close', () => {
      tcp.destroySoon();
      setTimeout(() => tcp.destroy(), CLOSE_MS).unref();
    });
    for (const socket of [tcp, far]) socket.setTimeout(0).setNoDelay(true);
    tcp.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    this.#wait();
    far.on('data', (chunk) => this.#fromPhone.read(chunk));
    if (farHead.length) far.unshift(farHead);
    far.pipe(tcp);
    if (head.length) tcp.unshift(head);
    tcp.on('data', (chunk) => this.#pass(chunk));
    tcp.on('end', () => {
      far.end();
      // The phone can be gone without a word, and the line would keep its place.
      setTimeout(() => tcp.destroy(), CLOSE_MS).unref();
    });
  }

  /** Not with `pipe`: of what is too much, nothing goes on. */
  #pass(chunk) {
    this.#fromPage.read(chunk);
    if (this.#fromPage.texts > MAX_LINE_TEXTS) return this.end();
    if (this.far.write(chunk)) return;
    this.tcp.pause();
    this.far.once('drain', () => this.tcp.resume());
  }

  #hear({ type, id, state, direction, reason }) {
    if (type === 'ringEnd' && reason === 'yours') this.#ring = id;
    if (type !== 'call') return;
    if (state === 'active') this.#ring = undefined;
    const isOn = state !== 'ended';
    if (isOn === this.call) return;
    this.call = isOn;
    if (isOn) {
      clearTimeout(this.#idle);
      return this.onCall(direction);
    }
    this.#wait();
    if (this.#ring && !NOT_MISSED.includes(reason)) this.onMissed(this.#ring);
    this.#ring = undefined;
  }

  /** Without a call it takes the place of another one. */
  #wait() {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.end(), IDLE_LINE_MS).unref();
  }

  end() {
    this.tcp.destroy();
  }

  signOut() {
    this.end();
  }
}

export class Phone {
  #settings;
  #api;
  #inbox;
  #encode;
  #log;
  #pages = new Set();
  #line = 'connecting';
  /** Who is calling now, by the id that the phone gives. */
  #rings = new Map();
  /** The last ones that somebody of the team took. */
  #taken = new Map();
  #tunnels = new Set();
  #isListening = false;
  #socket;
  #leaving;
  #cookie;
  #entering;
  /** No password is tried before. */
  #notBefore = 0;

  /** `settings`: service, origin, user, password. `encode(type, data)` makes the event that the pages get. */
  constructor(settings, { api, inbox, encode, log }) {
    this.#settings = settings;
    this.#api = api;
    this.#inbox = inbox;
    this.#encode = encode;
    this.#log = log;
  }

  // ---- the pages

  enter(page) {
    this.#pages.add(page);
    this.show(page);
    if (!this.#isListening) void this.#listen();
  }

  leave(page) {
    this.#pages.delete(page);
    if (this.#pages.size) return;
    clearTimeout(this.#leaving);
    this.#leaving = setTimeout(() => this.#pages.size || this.#socket?.close(), LEAVE_MS).unref();
  }

  /** All of it at once, so a page that missed something is right again with the next one. */
  show(page) {
    page.write(this.#event());
  }

  #event() {
    const rings = [...this.#rings.values()].map(({ id, number, address }) => ({
      id,
      number,
      chat: address && this.#inbox.chatOf(address),
    }));
    return this.#encode('phone', { line: this.#line, rings });
  }

  #tellAll(event = this.#event()) {
    for (const page of this.#pages) page.write(event);
  }

  /** For everybody it stops ringing when the phone says so. */
  decline(id, user) {
    const ring = this.#rings.get(id);
    if (!ring) throw new Refusal(404, 'noRing');
    if (this.#socket?.readyState !== WebSocket.OPEN) throw new Refusal(503, 'noPhone');
    // The phone counts what it is asked for, and this is the connection of everybody.
    if (Date.now() - ring.declinedAt < DECLINE_AGAIN_MS) return;
    ring.declinedAt = Date.now();
    this.#socket.send(JSON.stringify({ type: 'decline', id }));
    this.#log(`${user} declined a call`);
  }

  // ---- what the phone says

  async #listen() {
    this.#isListening = true;
    let failures = 0;
    while (this.#pages.size) {
      const line = await this.#hear();
      // What rang may still ring: nobody knows.
      this.#rings.clear();
      if (!this.#pages.size) break;
      this.#setLine(line);
      failures = line === 'connecting' ? 0 : failures + 1;
      await wait(Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** failures));
    }
    this.#line = 'connecting';
    this.#isListening = false;
  }

  #setLine(line) {
    if (line !== this.#line) this.#log(`the phone inside the panel: ${line}`);
    this.#line = line;
    this.#tellAll();
  }

  /** One connection, for as long as it lasts. @returns {Promise<string>} how the line is without it */
  async #hear() {
    let cookie;
    try {
      cookie = await this.#enterPhone();
    } catch (error) {
      return error.line ?? 'lost';
    }
    if (!this.#pages.size) return 'connecting';
    const { service, origin } = this.#settings;
    const socket = new WebSocket(`${service.replace(/^http/, 'ws')}/line`, { headers: { origin, cookie } });
    this.#socket = socket;
    let isHeard = false;
    let silence;
    await new Promise((resolve) => {
      const listen = () => {
        clearTimeout(silence);
        silence = setTimeout(resolve, SILENT_MS);
      };
      listen();
      socket.onmessage = ({ data }) => {
        isHeard = true;
        listen();
        this.#hearOne(data);
      };
      socket.onerror = socket.onclose = resolve;
    });
    clearTimeout(silence);
    socket.onmessage = null;
    socket.close();
    if (this.#socket === socket) this.#socket = undefined;
    return isHeard ? 'connecting' : 'lost';
  }

  #hearOne(data) {
    let message;
    try {
      message = JSON.parse(data) ?? {};
    } catch {
      return;
    }
    const { type, id, state, reason } = message;
    if (type === 'line' && LINE_STATES.includes(state) && state !== this.#line) this.#setLine(state);
    if (typeof id !== 'string') return;
    if (type === 'ring') this.#ring(id, numberIn(message.number));
    if (type === 'ringEnd') this.#ringEnd(id, String(reason), numberIn(message.number));
  }

  #ring(id, number) {
    const known = this.#rings.get(id);
    if (!known && this.#rings.size >= MAX_RINGS) return;
    const ring = known ?? { id };
    // It can come later, when WhatsApp says whose the private address is.
    if (number) Object.assign(ring, { number, address: `${number}@s.whatsapp.net` });
    this.#rings.set(id, ring);
    this.#taken.delete(id);
    this.#tellAll();
    void this.#recognize(ring);
  }

  /** Looks for the chat and the card of who calls. It rings meanwhile. */
  async #recognize(ring) {
    if (!ring.address) {
      const address = await this.#api.callerOf(ring.id).catch(() => undefined);
      ring.address ??= address;
    }
    if (!ring.address) return;
    await this.#inbox.meet(ring.address);
    if (this.#rings.get(ring.id) === ring) this.#tellAll();
  }

  #ringEnd(id, reason, number) {
    const ring = this.#rings.get(id);
    if (!ring) return;
    this.#rings.delete(id);
    ring.number ??= number;
    if (reason === 'taken') {
      this.#taken.set(id, ring);
      if (this.#taken.size > MAX_RINGS) this.#taken.delete(this.#taken.keys().next().value);
    }
    this.#tellEnd(ring, reason);
    this.#tellAll();
  }

  #tellEnd({ id, number, address }, reason) {
    const chat = address && this.#inbox.chatOf(address);
    this.#tellAll(this.#encode('ringEnd', { id, reason, number, chat }));
  }

  /** The team was told that somebody answered, and whoever called gave up before they could talk. The phone does not say it. */
  async #missLater(id) {
    const ring = this.#taken.get(id);
    await wait(RING_AGAIN_MS, undefined, { ref: false });
    // The mobile can pick it up while somebody answers here, and the phone calls that missed too.
    const isElsewhere = await this.#api.isElsewhere(id).catch(() => false);
    if (!ring || this.#taken.get(id) !== ring) return;
    this.#taken.delete(id);
    this.#tellEnd(ring, isElsewhere ? 'elsewhere' : 'missed');
  }

  // ---- to be let in

  /** The cookie of the panel in the phone. It is asked first: a WebSocket that is refused does not say why. */
  async #enterPhone() {
    if (!this.#cookie) return this.#signIn();
    const res = await this.#ask('/session', { headers: { cookie: this.#cookie } });
    const { user } = await res.json().catch(() => ({}));
    return user ? this.#cookie : this.#signIn();
  }

  #signIn() {
    this.#entering ??= this.#sendPassword().finally(() => (this.#entering = undefined));
    return this.#entering;
  }

  async #sendPassword() {
    if (Date.now() < this.#notBefore) throw new NoPhone('noEntry');
    const { origin, user, password } = this.#settings;
    const res = await this.#ask('/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ user, password }),
    });
    await res.body?.cancel();
    this.#cookie = res.ok ? cookieOf(res) : undefined;
    if (this.#cookie) return this.#cookie;
    if (res.status >= 500) throw new NoPhone('lost');
    this.#notBefore = Date.now() + Math.max(WRONG_PASSWORD_MS, Number(res.headers.get('retry-after')) * 1_000);
    this.#log(`the phone does not let the panel in: ${res.status}`);
    throw new NoPhone('noEntry');
  }

  async #ask(path, options) {
    try {
      const signal = AbortSignal.timeout(ASK_TIMEOUT_MS);
      return await fetch(`${this.#settings.service}${path}`, { ...options, redirect: 'error', signal });
    } catch {
      throw new NoPhone('lost');
    }
  }

  // ---- the line of a call

  /** Whether one more fits. */
  hasRoom(user) {
    const own = [...this.#tunnels].filter(({ session }) => session.user === user);
    return this.#tunnels.size < MAX_LINES && own.length < MAX_LINES_PER_PERSON;
  }

  /** Joins a page that asked for a WebSocket with the phone. It throws before anything is answered. */
  async join({ tcp, head, key, session }) {
    if (tcp.destroyed) return;
    const tunnel = new Tunnel(session, tcp, {
      onCall: (direction) => this.#log(`${session.user} ${direction === 'outgoing' ? 'calls' : 'answers a call'}`),
      onMissed: (id) => void this.#missLater(id),
      onClose: () => this.#tunnels.delete(tunnel),
    });
    this.#tunnels.add(tunnel);
    const cookie = this.#cookie ?? (await this.#signIn());
    const found = await this.#knock(key, cookie, tcp).catch(async (error) => {
      // The phone started again, or the session of the panel is over there.
      if (error.status !== 401) throw error;
      return this.#knock(key, await this.#signIn(), tcp);
    });
    if (tcp.destroyed) return void found.far.destroy();
    tunnel.join(found.far, { ...found, head });
  }

  /** Nothing that the browser sent goes on, besides the key of the WebSocket: its cookie is of the panel. */
  #knock(key, cookie, tcp) {
    const { service, origin } = this.#settings;
    const { request } = service.startsWith('https:') ? https : http;
    return new Promise((resolve, reject) => {
      const asked = request(`${service}/line`, {
        agent: false,
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': key,
          origin,
          cookie,
        },
      });
      const stop = () => asked.destroy();
      const last = setTimeout(stop, ASK_TIMEOUT_MS);
      tcp.once('close', stop);
      const over = () => {
        clearTimeout(last);
        tcp.off('close', stop);
      };
      asked.once('upgrade', (res, far, farHead) => {
        over();
        resolve({ far, farHead, accept: res.headers['sec-websocket-accept'] });
      });
      asked.once('response', (res) => {
        over();
        res.destroy();
        reject(new NoPhone('lost', res.statusCode));
      });
      asked.on('error', () => {
        over();
        reject(new NoPhone('lost'));
      });
      asked.end();
    });
  }

  /** Hangs up every call: without its page, the phone does it. */
  stop() {
    for (const tunnel of this.#tunnels) tunnel.end();
    this.#pages.clear();
    this.#socket?.close();
  }
}
