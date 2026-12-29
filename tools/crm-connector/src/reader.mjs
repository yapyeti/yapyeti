import { createHash } from 'node:crypto';
import { readCall } from './calls.mjs';
import { finished } from './conversations.mjs';
import { readMessage } from './messages.mjs';
import { readAddress } from './phones.mjs';
import { callText, conversationText } from './texts.mjs';

/**
 * Asks YapYeti what is new, and leaves in the memory what has to be logged. It asks instead of using the webhook, which
 * an instance has only one of and is the one of its owner; and what the connector missed while it was off is still
 * there to be asked for.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The furthest that it looks for what arrives late. */
export const LATE_DAYS = 7;
/** A call is known when it starts, and logged when it ends. */
const BACK = { messages: 15 * MINUTE, calls: 4 * HOUR };
/** More than a conversation takes to be over: what is deleted meanwhile is not logged. */
const MARGIN = 5 * MINUTE;
const PAGE = 100;
/** Between two pages, this many times what the last one took: most of the time the database is for the others. */
const REST = 4;
const MAX_REST_MS = 10_000;

const iso = (at) => new Date(at).toISOString();

/** Always the same for the same thing, also if the memory is lost and everything is read again. */
export const referenceOf = (...parts) =>
  `yy-${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 20)}`;

/**
 * How far back to look again. WhatsApp delivers late what was sent while the phone or the server were off: every time a
 * little, every hour a day, and every day a week. After a start all of them are due.
 */
class LookBack {
  /** @param {number} shortest */
  constructor(shortest) {
    this.steps = [
      { every: DAY, back: LATE_DAYS * DAY, lastAt: -Infinity },
      { every: HOUR, back: DAY, lastAt: -Infinity },
      { every: 0, back: shortest, lastAt: -Infinity },
    ];
  }

  due(now) {
    // Before the last time, the clock went back: nobody knows what was missed.
    return this.steps.findIndex(({ every, lastAt }) => now - lastAt >= every || now < lastAt);
  }

  back(now) {
    return this.steps[this.due(now)].back;
  }

  /** The longer one also looked at what the shorter ones do. */
  done(now) {
    for (const step of this.steps.slice(this.due(now))) step.lastAt = now;
  }
}

/** A server without voice, or a channel without calls, says so with these: it is not a failure. */
const isWithoutVoice = (error) => error?.status === 400 || error?.status === 404;

export class Reader {
  /**
   * @param {{ yapyeti: any, store: import('./store.mjs').Store, lock: import('./lock.mjs').TimedLock, settings: any,
   *   clock: ReturnType<typeof import('./texts.mjs').clockOf>, now: () => number,
   *   sleep: (ms: number) => Promise<unknown> }} parts
   */
  constructor({ yapyeti, store, lock, settings, clock, now, sleep }) {
    this.yapyeti = yapyeti;
    this.store = store;
    this.lock = lock;
    this.settings = settings;
    this.clock = clock;
    this.now = now;
    this.sleep = sleep;
    this.pageSize = PAGE;
    this.lookBack = {
      messages: new LookBack(Math.max(BACK.messages, settings.quietMs + MARGIN)),
      calls: new LookBack(BACK.calls),
    };
    this.withoutVoiceUntil = 0;
  }

  /** From when. Whoever installs it does not want to see years of messages arrive in their CRM. */
  since() {
    const known = this.store.meta('since');
    return Number(known ?? this.store.setMeta('since', this.settings.since ?? this.now()));
  }

  readUpTo() {
    return Math.min(Number(this.store.meta('messages_until') ?? this.since()), this.now());
  }

  async poll() {
    await this.readOwnNumber();
    if (this.settings.conversations) await this.readMessages();
    if (this.settings.calls) await this.readCalls();
  }

  async readOwnNumber() {
    const { instance } = this.settings;
    const list = await this.yapyeti.instances.fetchInstances({ instanceName: instance });
    const own = readAddress(list?.find(({ name }) => name === instance)?.ownerJid).phone;
    if (own) this.store.setMeta('own_number', own);
  }

  /** Day by day, so that after a long time without reading each step is short and what is done is kept. */
  async readMessages() {
    const now = this.now();
    this.pageSize = PAGE;
    let from = Math.max(this.since(), this.readUpTo() - this.lookBack.messages.back(now));
    while (from < now) {
      const to = Math.min(from + DAY, now);
      await this.readWindow(from, to);
      await this.lock.run(() => {
        this.store.setMeta('messages_until', Math.max(this.readUpTo(), to));
        this.closeConversations();
      });
      from = to;
    }
    this.lookBack.messages.done(now);
  }

  async readWindow(from, to) {
    // Both dates always: without one of them, YapYeti takes the filter out and gives everything.
    const where = { messageTimestamp: { gte: iso(from), lte: iso(to) } };
    let page = 1;
    let pages;
    do {
      const startedAt = this.lock.clock();
      pages = await this.readPage(where, page);
      // With pages of another size, the window starts again: what is repeated is already known.
      page = pages === undefined ? 1 : page + 1;
      await this.rest(startedAt);
    } while (pages === undefined || page <= pages);
  }

  rest(startedAt) {
    const ms = Math.min((this.lock.clock() - startedAt) * REST, MAX_REST_MS);
    return this.lock.rest(() => this.sleep(ms));
  }

  /** @returns {Promise<number | undefined>} How many pages there are. Nothing if they have to be smaller. */
  async readPage(where, page) {
    const { instance } = this.settings;
    let answer;
    try {
      answer = await this.yapyeti.chats.findMessages(instance, { where, page, offset: this.pageSize });
    } catch (error) {
      if (error?.reason !== 'too-large' || this.pageSize === 1) throw error;
      this.pageSize = Math.ceil(this.pageSize / 4);
      return undefined;
    }
    const { records = [], pages = 0 } = answer?.messages ?? {};
    await this.lock.run(() => this.store.together(() => records.forEach((row) => this.keepMessage(row))));
    return pages;
  }

  isOurs({ person, at }) {
    if (at < this.since() || (person.phone && person.phone === this.store.meta('own_number'))) return false;
    return !this.store.isErased(person, at);
  }

  keepMessage(row) {
    const message = readMessage(row, this.store.meta('own_number'));
    if (!message || !this.isOurs(message)) return;
    this.store.addMessage(message, { now: this.now(), withText: this.settings.text });
  }

  closeConversations() {
    const { quietMs } = this.settings;
    const times = { quietMs, settleMs: Math.min(quietMs, 2 * MINUTE), readUpTo: this.readUpTo(), now: this.now() };
    for (const [personId, messages] of this.store.waitingMessages())
      for (const group of finished(messages, times))
        this.store.together(() => this.keepConversation(this.store.person(personId), group));
  }

  keepConversation(person, group) {
    const { instance, text: withText } = this.settings;
    const contents = group.map((message) => this.store.messageContent(message));
    const [first, last] = [group[0], group[group.length - 1]];
    // With its time: whoever sends it chooses the id, and can use it again.
    const ref = referenceOf(instance, person.lid ?? person.phone, first.from_me, first.wa_id, first.at);
    const logged = this.store.entryOf(ref);
    if (logged) {
      const known = group.filter(({ at }) => at <= logged.ended_at);
      return this.store.assignMessages(known, logged.id);
    }
    const received = group.filter(({ from_me: fromMe }) => !fromMe).length;
    const ad = contents.find((content) => content.ad)?.ad;
    const conversation = {
      startedAt: first.at,
      endedAt: last.at,
      received,
      sent: group.length - received,
      ad: ad && JSON.parse(ad),
    };
    const messages = group.map(({ at, from_me: fromMe }, index) => ({
      at,
      fromMe: Boolean(fromMe),
      text: contents[index].text ?? '',
    }));
    const written = { ...conversation, ref, name: person.name, messages: withText ? messages : undefined };
    const data = { ...conversation, ref, instance, ...conversationText(written, this.clock) };
    const entryId = this.store.addEntry({ ref, kind: 'conversation', personId: person.id, data, now: this.now() });
    this.store.assignMessages(group, entryId);
  }

  async readCalls() {
    const now = this.now();
    if (now < this.withoutVoiceUntil) return;
    const until = Math.min(Number(this.store.meta('calls_until') ?? this.since()), now);
    const open = this.store.oldestOpenCall(now - LATE_DAYS * DAY) ?? now;
    const from = Math.max(this.since(), Math.min(until - this.lookBack.calls.back(now), open));
    try {
      await this.readCallPages({ since: iso(from), until: iso(now), limit: 100 });
    } catch (error) {
      if (!isWithoutVoice(error)) throw error;
      this.withoutVoiceUntil = now + HOUR;
      return;
    }
    this.lookBack.calls.done(now);
    this.store.setMeta('calls_until', now);
  }

  async readCallPages(filter) {
    let cursor;
    do {
      const startedAt = this.lock.clock();
      const page = await this.yapyeti.calls.history(this.settings.instance, { ...filter, ...(cursor && { cursor }) });
      await this.lock.run(() => this.store.together(() => page.calls?.forEach((call) => this.keepCall(call))));
      cursor = page.nextCursor;
      await this.rest(startedAt);
    } while (cursor);
  }

  keepCall(row) {
    const call = readCall(row, this.now());
    if (!call || !this.isOurs(call)) return;
    const { instance } = this.settings;
    const ref = referenceOf(instance, 'call', call.id);
    if (this.store.entryOf(ref)) return;
    if (!call.isOver) return this.store.setOpenCall(call);

    const personId = this.store.knowPerson(call.person);
    const data = { ...call.data, ref, instance, ...callText({ ...call.data, ref }, this.clock) };
    this.store.addEntry({ ref, kind: 'call', personId, data, now: this.now() });
    this.store.endCall(call.id);
  }
}
