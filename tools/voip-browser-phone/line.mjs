// The calls: what the pages ask for, what the API of YapYeti does, and the connector sockets that carry the voice.
//
// A person takes longer to answer than YapYeti waits for a connector (VOIP_BRIDGE_CONNECT_TIMEOUT_MS). So nothing is
// opened while a call rings: the calls are read from the API, and only when somebody presses "Answer" is YapYeti asked
// to pick up. Then the connector takes the socket at once. If nobody answers, it keeps ringing on the phone.
import { WebSocket } from 'ws';

const POLL_MS = 1_000;
const SHORT_TIMEOUT_MS = 5_000;
const CALL_TIMEOUT_MS = 30_000; // to place or answer: YapYeti waits up to 15 s for the connector, and then for WhatsApp
const LOST_POLLS = 5; // failed in a row before the rings are forgotten
const NUMBER_TRIES = 5;
const MAX_BACKLOG_BYTES = 32_000; // a second of voice: later than that, it is better lost
const MAX_AUDIO_BYTES = 64 * 1_024;
const HANGUP_TIMEOUT_MS = 3_000;
const HANGUP_RETRIES_MS = [0, 2_000, 10_000];
const CONNECT_MS = 15_000; // from the moment YapYeti picks up until the voice can pass
const SILENT_PAGE_MS = 10_000;

/** What comes from outside can be anything, and one that cannot be made into a text would end the service. */
const textOf = (value) => (typeof value === 'string' ? value : '');

const ID_LENGTH = /^.{1,128}$/; // whoever calls chooses it, and it goes to every page
const PHONE_JID = /^([1-9]\d{4,14})(?::\d+)?@s\.whatsapp\.net$/;

/** One socket of YapYeti: a call. What comes before it is known whose call it is, is kept. */
export class Leg {
  answered = false;
  /** How it ended. */
  end;
  /** YapYeti said that it is over, so there is nothing left to hang up. */
  isTold = false;
  peer;
  /** Its call. */
  owner;
  #isAsked = false;

  constructor(socket) {
    this.socket = socket;
    socket.on('message', (data, isBinary) => (isBinary ? this.owner?.fromPhone(data) : this.#control(data)));
    socket.on('error', () => undefined); // `close` always follows
    socket.on('close', () => this.#ended({ by: 'connection' }));
  }

  #control(data) {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (message?.v !== 1) return;
    if (message.type === 'start') this.peer = message.peer;
    if (message.type === 'answered' && !this.answered) {
      this.answered = true;
      this.owner?.onAnswered();
    }
    if (message.type === 'ended') {
      this.isTold = true;
      this.#ended({ by: textOf(message.by), reason: textOf(message.reason) });
    }
  }

  #ended(end) {
    if (this.end) return;
    this.end = end;
    this.owner?.onLegEnd(end);
  }

  /** Before `answered` YapYeti would keep it, and the other person would hear what was said while it rang. */
  speak(pcm) {
    if (!this.answered || this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount < MAX_BACKLOG_BYTES) this.socket.send(pcm);
  }

  hangUp() {
    if (this.#isAsked || this.socket.readyState !== WebSocket.OPEN) return;
    this.#isAsked = true;
    // `clear` first: otherwise the voice that waits is played before hanging up.
    for (const message of [{ type: 'clear' }, { type: 'hangup', reason: 'browser phone' }])
      this.socket.send(JSON.stringify({ v: 1, ...message }));
  }
}

/** A call of a page, from the button to the end. */
class Call {
  leg;
  callId;
  /** Why it ended, as the page is told. */
  over;
  #timers = new Set();
  #heardAt = 0;

  /** `own` is how the page calls it. */
  constructor(line, page, direction, own, number) {
    Object.assign(this, { line, page, direction, own, number });
    page.call = this;
    this.tell('calling');
  }

  tell(state, more) {
    this.page.send({ type: 'call', own: this.own, state, direction: this.direction, number: this.number, name: this.name, ...more });
  }

  #after(ms, action) {
    this.#timers.add(setTimeout(action, ms));
  }

  /** YapYeti placed or answered it, on that leg. */
  join(callId, leg) {
    this.callId = callId;
    this.leg = leg;
    leg.owner = this;
    // Whoever calls writes the name. Some characters would turn around what is next to it.
    const { name, number } = leg.peer ?? {};
    this.name = textOf(name).replace(/\p{C}/gu, '').slice(0, 100) || undefined;
    this.number ??= textOf(number).slice(0, 20) || undefined;
    if (leg.end) return this.onLegEnd(leg.end);
    if (this.over) return this.#drop();
    if (leg.answered) return this.onAnswered();
    // YapYeti would leave it like that until its longest duration.
    if (this.direction === 'outgoing') this.#after(this.line.options.ringMs, () => this.hangUp('noAnswer'));
    else this.#after(CONNECT_MS, () => this.hangUp('connection'));
  }

  onAnswered() {
    if (this.over) return;
    this.#stopTimers();
    this.#heardAt = Date.now();
    this.tell('active');
    // The page sends sound all the time, also when it is muted. If it stops, nobody is there: a frozen tab, a phone
    // that was put away. Its socket can still answer the pings.
    const check = setInterval(() => {
      if (Date.now() - this.#heardAt > SILENT_PAGE_MS) this.hangUp('pageGone');
    }, 1_000);
    this.#timers.add(check);
  }

  fromPage(pcm) {
    if (this.over || !pcm.length || pcm.length % 2 || pcm.length > MAX_AUDIO_BYTES) return;
    this.#heardAt = Date.now();
    this.leg?.speak(pcm);
  }

  fromPhone(pcm) {
    if (!this.over && this.leg.answered) this.page.sendAudio(pcm, MAX_BACKLOG_BYTES);
  }

  onLegEnd({ by, reason }) {
    this.finish(this.#reasonOf(by, reason));
    // Only the socket is over. With the network cut, YapYeti may not know, and the other person would be left alone.
    if (by === 'connection' && !this.leg.isTold) void this.line.hangUpByApi(this.callId);
  }

  #reasonOf(by, reason) {
    if (by === 'peer') {
      if (this.leg.answered || this.direction === 'incoming') return 'peer';
      if (/busy/i.test(reason)) return 'busy';
      return /time|no.?answer/i.test(reason) ? 'noAnswer' : 'declined';
    }
    if (by === 'missed') return 'missed';
    if (by === 'elsewhere') return 'elsewhere';
    // Nobody hung up here: it is the longest duration, or the API.
    if (by === 'local') return this.leg.answered ? 'yapyeti' : 'failed';
    return 'connection';
  }

  /** Ends it from this side. */
  hangUp(why = 'you') {
    if (this.over) return;
    this.finish(why);
    // Without a leg yet, `join` hangs up as soon as there is one.
    if (this.leg) this.#drop();
    else this.line.dropAbandoned(this.direction);
  }

  finish(why) {
    if (this.over) return;
    this.over = why;
    this.#stopTimers();
    this.tell('ended', { reason: why });
    this.page.callOver();
  }

  #stopTimers() {
    this.#timers.forEach(clearInterval);
    this.#timers.clear();
  }

  #drop() {
    const { leg, line } = this;
    if (leg.end) return;
    leg.hangUp();
    // YapYeti closes the socket when the call has ended.
    setTimeout(() => {
      if (leg.end) return;
      line.log('a call did not end when asked: hanging up with the API');
      leg.socket.terminate(); // and `onLegEnd` asks the API
    }, HANGUP_TIMEOUT_MS);
  }
}

/** The calls of one instance, and the pages that are open. */
export class Line {
  #pages = new Set();
  /** Calls that ring, by id and time: whoever calls chooses the id, and can repeat it. */
  #rings = new Map();
  /** Calls that were asked for to YapYeti, without an answer yet. */
  #asked = new Set();
  /** Sockets of YapYeti that no call has claimed yet, by session. */
  #legs = new Map();
  #state = 'connecting';
  #failures = 0;
  #polling = false;

  /** `options`: apiUrl, instance, key, ringMs. */
  constructor(options, log) {
    this.options = options;
    this.log = log;
  }

  // ---- pages

  enter(page) {
    this.#pages.add(page);
    page.send({ type: 'line', state: this.#state });
    for (const ring of this.#rings.values()) if (!ring.takenBy) page.send(this.#ringMessage(ring));
    void this.#poll();
  }

  leave(page) {
    this.#pages.delete(page);
    page.call?.hangUp('pageGone');
  }

  #tellAll(message, except) {
    for (const page of this.#pages) if (page !== except) page.send(message);
  }

  // ---- what a page asks for

  async dial(page, own, number) {
    if (page.call) return;
    const call = new Call(this, page, 'outgoing', own, number);
    await this.#ask(call, 'place', { number });
  }

  async answer(page, own, id) {
    const ring = this.#rings.get(id);
    if (page.call) return;
    // Nothing waits between looking and taking it, so two people cannot both have it.
    if (!ring || ring.takenBy) return page.send({ type: 'ringEnd', id, reason: ring ? 'taken' : 'missed' });
    ring.takenBy = page;
    this.#tellAll({ type: 'ringEnd', id, reason: 'taken' }, page);
    page.send({ type: 'ringEnd', id, reason: 'yours' });
    const call = new Call(this, page, 'incoming', own, ring.number);
    const isUp = await this.#ask(call, 'accept', { callId: ring.callId });
    // It can still ring, and somebody else can try. If it does not, the next look at the API says it.
    if (isUp || !this.#rings.has(id)) return;
    ring.takenBy = undefined;
    this.#tellAll(this.#ringMessage(ring));
  }

  async decline(page, id) {
    const ring = this.#rings.get(id);
    if (!ring || ring.takenBy) return;
    ring.takenBy = page;
    const { status } = await this.#api('reject', { callId: ring.callId }, CALL_TIMEOUT_MS);
    if (status === 200) return this.#tellAll({ type: 'ringEnd', id, reason: 'declined' });
    // It goes on ringing, or it had already ended and the next look at the API says how.
    this.log(`YapYeti answered ${status} to a decline`);
    ring.takenBy = undefined;
    if (!this.#rings.has(id)) this.#tellAll({ type: 'ringEnd', id, reason: 'missed', number: ring.number });
  }

  /** Asks YapYeti for the call, and joins it with the socket that YapYeti opened for it. Whether it is up. */
  async #ask(call, route, body) {
    this.#asked.add(call);
    try {
      const { status, body: view } = await this.#api(route, { ...body, bridge: true }, CALL_TIMEOUT_MS);
      if (status !== 200 && status !== 201) {
        const why = refusalOf(status, view);
        this.log(`${route} was refused: ${status} ${why}`);
        call.finish(why);
        return false;
      }
      const leg = this.#legs.get(view?.bridge?.sessionId);
      if (leg) {
        this.#legs.delete(view.bridge.sessionId);
        call.join(view.callId, leg);
        return true;
      }
      this.log('YapYeti opened that call on another connector: check the one of the instance');
      call.finish('connector');
      await this.hangUpByApi(view?.callId);
      return true;
    } finally {
      this.#asked.delete(call);
      this.#dropUnclaimed();
    }
  }

  async hangUpByApi(callId) {
    if (!callId) return;
    for (const wait of HANGUP_RETRIES_MS) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      const { status } = await this.#api('hangup', { callId }, SHORT_TIMEOUT_MS);
      // 400 and 404: it had already ended.
      if ([200, 400, 404].includes(status)) return;
      this.log(`YapYeti answered ${status} to a hang up`);
    }
  }

  // ---- the sockets of YapYeti

  /** Only a call that somebody here has just asked for. Any other would be answered with nobody to speak on it. */
  expects(direction) {
    const waiting = [...this.#legs.values()].filter((leg) => leg.direction === direction && !leg.end).length;
    return waiting < this.#wanted(direction);
  }

  #wanted(direction) {
    return [...this.#asked].filter((call) => call.direction === direction && !call.over).length;
  }

  /** Whoever asked for a call left before YapYeti answered. If it was the only one, its socket is known already. */
  dropAbandoned(direction) {
    if (this.#wanted(direction)) return;
    for (const leg of this.#legs.values()) if (leg.direction === direction) leg.hangUp();
  }

  addLeg(sessionId, direction, socket) {
    const leg = Object.assign(new Leg(socket), { direction });
    this.#legs.set(sessionId, leg);
  }

  /** The API did not say whose they are, and nobody else will: closing them hangs up. */
  #dropUnclaimed() {
    for (const [id, leg] of this.#legs) {
      if ([...this.#asked].some(({ direction }) => direction === leg.direction)) continue;
      this.#legs.delete(id);
      leg.hangUp();
      leg.socket.close(1000);
    }
  }

  // ---- what rings

  async #poll() {
    if (this.#polling) return;
    this.#polling = true;
    // Without pages there is nobody to tell.
    while (this.#pages.size) {
      const { status, body } = await this.#api('status', {}, SHORT_TIMEOUT_MS);
      const calls = status === 200 && Array.isArray(body?.calls) ? body.calls : undefined;
      this.#setState(calls ? stateOf(body) : status === 0 || status >= 500 ? 'unreachable' : 'refused');
      if (calls) this.#look(calls);
      else if (++this.#failures >= LOST_POLLS) this.#forgetRings();
      if (calls) this.#failures = 0;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    this.#polling = false;
    // It is not known for how long nobody will look.
    this.#rings.clear();
    this.#state = 'connecting';
  }

  #setState(state) {
    if (state === this.#state) return;
    this.#state = state;
    this.log(`line: ${state}`);
    this.#tellAll({ type: 'line', state });
  }

  /** They may still ring: nobody knows. */
  #forgetRings() {
    for (const id of this.#rings.keys()) this.#tellAll({ type: 'ringEnd', id, reason: 'unknown' });
    this.#rings.clear();
  }

  #look(all) {
    const calls = all.filter((call) => ID_LENGTH.test(textOf(call?.callId)) && textOf(call.createdAt));
    const now = new Map(calls.map((call) => [`${call.callId} ${call.createdAt}`, call]));
    for (const [id, ring] of this.#rings) {
      const call = now.get(id);
      if (call?.status === 'ringing' && !call.endedAt) continue;
      this.#rings.delete(id);
      if (!ring.takenBy) this.#tellAll({ type: 'ringEnd', id, reason: ringEndOf(call), number: ring.number });
    }
    for (const [id, call] of now) {
      const isRinging = call.direction === 'incoming' && call.status === 'ringing' && !call.endedAt;
      if (!isRinging || textOf(call.peer).endsWith('@g.us')) continue;
      if (!this.#rings.has(id)) {
        const ring = { id, callId: call.callId, number: PHONE_JID.exec(textOf(call.peer))?.[1], tries: 0 };
        this.#rings.set(id, ring);
        this.#tellAll(this.#ringMessage(ring));
      }
      void this.#findNumber(this.#rings.get(id), call.createdAt);
    }
    for (const { call } of this.#pages) {
      if (!call?.leg || call.over || call.leg.answered || call.saidRinging) continue;
      if (!calls.some(({ callId, status }) => callId === call.callId && status === 'ringing')) continue;
      call.saidRinging = true;
      call.tell('ringing');
    }
  }

  /** WhatsApp can name the caller by an address without the number. The history has it, if WhatsApp confirmed it. */
  async #findNumber(ring, createdAt) {
    if (ring.number || ring.tries >= NUMBER_TRIES) return;
    ring.tries++;
    const { body } = await this.#api('history', { direction: 'incoming', limit: 20 }, SHORT_TIMEOUT_MS);
    const calls = Array.isArray(body?.calls) ? body.calls : [];
    const known = calls.find((call) => call.callId === ring.callId && call.createdAt === createdAt);
    if (ring.number || !/^\d{5,15}$/.test(textOf(known?.peerNumber))) return;
    ring.number = known.peerNumber;
    if (this.#rings.get(ring.id) === ring && !ring.takenBy) this.#tellAll(this.#ringMessage(ring));
  }

  #ringMessage({ id, number }) {
    return { type: 'ring', id, number };
  }

  /** Never throws: `status` is 0 if YapYeti did not answer. What it says is not logged: it can have a number. */
  async #api(route, body, timeoutMs) {
    const { apiUrl, instance, key } = this.options;
    try {
      const response = await fetch(`${apiUrl}/voip/${route}/${encodeURIComponent(instance)}`, {
        method: 'POST',
        headers: { apikey: key, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { status: response.status, body: await response.json().catch(() => undefined) };
    } catch {
      return { status: 0 };
    }
  }

  /** Hangs up every call. */
  stop() {
    for (const page of this.#pages) page.call?.hangUp('stopped');
    for (const leg of this.#legs.values()) leg.hangUp();
  }
}

const stateOf = ({ enabled, connected, bridgeConfigured }) => {
  if (!enabled) return 'disabled';
  if (!connected) return 'offline';
  return bridgeConfigured ? 'ready' : 'noConnector';
};

const ringEndOf = (call) => {
  if (!call || call.status === 'missed') return 'missed';
  if (call.status === 'rejected') return 'declined';
  return ['answeredElsewhere', 'active', 'connecting'].includes(call.status) ? 'elsewhere' : 'missed';
};

/** Why YapYeti did not place or answer the call, as the page is told. */
function refusalOf(status, body) {
  const items = [body?.response?.message ?? body?.message].flat();
  const message = items.map(textOf).join(' ');
  if (status === 0) return 'unreachable';
  if (status === 401) return 'refused';
  if (status === 403) return 'notAllowed';
  if (status === 404) return 'missed';
  if (status === 429) return /^max(Concurrent|Total)Calls/.test(message) ? 'lineBusy' : 'dayLimit';
  // The instance is not ready yet, and the connector was not even asked.
  if (status === 503) return items.some((item) => item?.nothingSent === true) ? 'offline' : 'connector';
  return /not connected|no WhatsApp session/.test(message) ? 'offline' : 'failed';
}
