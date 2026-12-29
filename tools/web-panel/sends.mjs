// The messages that people send from the panel. WhatsApp can ban an account for what it sends, and the person who reads gets
// every copy, so only what YapYeti says that it did not start is tried again by itself.
//
// A send can take a minute, more than what a proxy waits, and to hang up cancels it in YapYeti. So the page gets an answer at
// once, and how it ended later, as an event. If the page is closed meanwhile, the message goes out all the same.
import { Refusal } from './refusal.mjs';

export const MAX_TEXT = 10_000;
const AT_ONCE = 8;
const AT_ONCE_PER_PERSON = 4;
const MAX_PER_PERSON = 30;
const MAX_KEPT = 300;
/** The page has it by then: YapYeti stores it at once. */
const SENT_KEPT_MS = 10 * 60_000;
const MAX_IDS = 5_000;
const ID = /^[\w-]{16,64}$/;

export class Sends {
  #sends = new Map();
  /** Every id that was used, also of the ones that are no longer kept: the same one never sends twice. */
  #ids = new Set();
  /** The ones that wait, in the order in which they were written. */
  #queue = [];
  #running = new Map();
  #isStopping = false;

  constructor(api, inbox) {
    Object.assign(this, { api, inbox });
  }

  /** Takes a message to send. With an id that was already used it sends nothing. */
  add({ id, by, chatId, text }) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Refusal(400, 'badRequest');
    if (typeof text !== 'string' || !text.trim()) throw new Refusal(400, 'noText');
    if (text.length > MAX_TEXT) throw new Refusal(413, 'textTooLong');
    if (this.#isStopping) throw new Refusal(503, 'busy', 5);
    const address = this.inbox.addressOf(chatId);
    const known = this.#sends.get(id);
    if (known?.by === by && known.text === text && this.inbox.has(chatId, known.address)) return this.#viewOf(known);
    if (known || this.#ids.has(id)) throw new Refusal(409, 'sentBefore');

    const { yapyeti, whatsapp, sending } = this.inbox.status;
    if (yapyeti === 'ok' && whatsapp !== 'connected') throw new Refusal(409, 'disconnected');
    if (yapyeti === 'ok' && sending === 'stopped') throw new Refusal(409, 'stopped');
    this.#sweep();
    const open = this.#notSent();
    if (open.filter((send) => send.by === by).length >= MAX_PER_PERSON) throw new Refusal(429, 'tooManyPending');
    // Of the whole team: this person may have none to discard.
    if (open.length >= MAX_KEPT) throw new Refusal(503, 'busy', 30);

    const send = { id, by, address, text, at: Date.now(), state: 'sending' };
    this.#sends.set(id, send);
    this.#ids.add(id);
    if (this.#ids.size > MAX_IDS) this.#ids.delete(this.#ids.values().next().value);
    this.#queue.push(send);
    this.#next();
    return this.#viewOf(send);
  }

  /** In a chat they go out one after the other. The chat is looked at each time: two can be found to be the same person. */
  #next() {
    const running = [...this.#running.keys()];
    const busy = new Set(running.map(({ address }) => this.inbox.idOf(address)));
    for (const send of [...this.#queue]) {
      if (this.#running.size >= AT_ONCE) return;
      const chatId = this.inbox.idOf(send.address);
      const own = [...this.#running.keys()].filter(({ by }) => by === send.by).length;
      if (!busy.has(chatId) && own < AT_ONCE_PER_PERSON) {
        this.#queue.splice(this.#queue.indexOf(send), 1);
        const run = this.#run(send, chatId).finally(() => {
          this.#running.delete(send);
          this.#next();
        });
        this.#running.set(send, run);
      }
      busy.add(chatId); // also if it waits, so that no other one of its chat goes before
    }
  }

  async #run(send, chatId) {
    const unread = await this.inbox.unreadOf(chatId).catch(() => []);
    const how = await this.#give(send.text, chatId);
    this.#end(send, how);
    // To answer a chat reads it, as in the phone. Not before: who wrote would see that it was read, and no answer.
    if (how.state === 'sent') return this.inbox.markRead(chatId, unread).catch(() => undefined);
    if (how.error === 'stopped') this.inbox.lookAgain();
    // What follows was written to go after this one.
    const chat = this.inbox.idOf(send.address);
    this.#leaveOut(({ address }) => this.inbox.idOf(address) === chat, 'previousNotSent');
  }

  /** Only in a chat that is there: nobody gets a first message from here. */
  async #give(text, chatId) {
    let to;
    try {
      if (!(await this.inbox.isThere(chatId))) return { state: 'notSent', error: 'notStarted' };
      to = await this.inbox.replyAddressOf(chatId);
    } catch {
      return { state: 'notSent', error: 'unreachable' };
    }
    return this.api.send(to, text);
  }

  #end(send, { state, ref, error, retryAfter }) {
    Object.assign(send, { state, ref, error, endedAt: Date.now() });
    if (retryAfter) send.retryAt = Date.now() + retryAfter * 1_000;
    this.inbox.tell('send', this.#viewOf(send));
  }

  /** Does not send the ones that wait and pass the test. */
  #leaveOut(test, error) {
    const left = this.#queue.filter(test);
    this.#queue = this.#queue.filter((send) => !left.includes(send));
    for (const send of left) this.#end(send, { state: 'notSent', error });
  }

  /** Before the service ends: what waits is not sent, and what is on its way gets its answer. */
  async stop() {
    this.#isStopping = true;
    this.#leaveOut(() => true, 'panelStopped');
    await Promise.all(this.#running.values());
  }

  /** The person has seen how it ended. One that is on its way cannot be stopped. */
  discard(id) {
    const send = this.#sends.get(id);
    if (!send) return;
    if (send.state === 'sending') throw new Refusal(409, 'stillSending');
    this.#sends.delete(id);
    this.inbox.tell('send', { ...this.#viewOf(send), state: 'discarded', text: undefined });
  }

  /** The ones of a chat that the page has to show, the oldest first. */
  of(chatId) {
    this.#sweep();
    return [...this.#sends.values()].map((send) => this.#viewOf(send)).filter((send) => send.chatId === chatId);
  }

  /** The ones of every chat that wait, or that did not go out. */
  pending() {
    return this.#notSent().map((send) => this.#viewOf(send));
  }

  #notSent() {
    return [...this.#sends.values()].filter(({ state }) => state !== 'sent');
  }

  #sweep() {
    const sent = [...this.#sends.values()].filter(({ state }) => state === 'sent');
    sent.forEach(({ id, endedAt }, at) => {
      if (Date.now() - endedAt > SENT_KEPT_MS || at < sent.length - MAX_KEPT) this.#sends.delete(id);
    });
  }

  #viewOf({ id, by, address, text, at, state, ref, error, retryAt }) {
    return { id, chatId: this.inbox.idOf(address), by, text, at, state, ref, error, retryAt };
  }
}
