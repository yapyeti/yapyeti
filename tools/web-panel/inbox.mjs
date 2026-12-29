// What all the open pages share: the state of WhatsApp, the chats and the new messages.
//
// YapYeti is asked once every few seconds for the newest messages, whoever many pages there are, and only while there is one.
// The chats are a heavier question, so they are asked for again when something changed. The pages get the changes as events.
//
// An address has the number of a person inside, so none goes to a page nor to the log of a proxy: a chat has an id, made with
// a secret that lasts as long as the service. A page can only name a chat that was given to it.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

import { plain } from './cards.mjs';
import { canShow, MAX_FILE_BYTES } from './files.mjs';
import { Refusal } from './refusal.mjs';
import { isGroup, isPhone, numberOf } from './rows.mjs';
import { CHATS_AT_ONCE, MESSAGES_AT_ONCE } from './yapyeti.mjs';

const CHATS_PER_PAGE = 50;
const MAX_LINES = 5_000;
const MAX_IDS = 20_000;
const MAX_PREVIEW = 200;
const MAX_QUERY = 120;
/** Newest messages that are read when many came at once. With more, the pages load everything again. */
const MAX_PAGES_BACK = 4;
const REFRESH_MIN_MS = 5_000;
const REFRESH_MAX_MS = 60_000;
const SLOW_MS = 15_000;
const RELOAD_MIN_MS = 15_000;
/** While somebody waits for the chats, as a reload makes it start again. */
const RELOAD_MAX_MS = 60_000;
const ASK_AGAIN_MS = 10_000;
/** What the messages of an answer say, in characters. One can have 65,536. */
const MAX_PAGE_TEXT = 1_000_000;
const MAX_TO_READ = MESSAGES_AT_ONCE;

const markOf = (row) => createHash('sha256').update(JSON.stringify(row)).digest('base64');
/** Without a message there is no time: they go at the end. */
const byTime = ({ at: one = 0, id }, { at: other = 0, id: otherId }) => other - one || (id < otherId ? 1 : -1);

export class Inbox {
  status = {
    yapyeti: 'checking',
    sending: 'ok',
    account: undefined,
    history: { isArriving: false },
  };
  #api;
  #pollMs;
  #encode;
  #log;
  #secret = randomBytes(32);
  /** The id of a chat, to its address. */
  #ids = new Map();
  /** The chats as YapYeti has them: one for each address. */
  #lines = new Map();
  #read = 0;
  /** Of the chats, all that have something newer than this moment are known. */
  #from = Infinity;
  #loading;
  /** Changes when the chats are forgotten: what was asked before is of a list that is no longer there. */
  #age = 0;
  /** Who WhatsApp was asked for, and when it answered. */
  #asked = new Map();
  /** What WhatsApp is being asked, by address: whoever needs the same waits for the same answer. */
  #asking = new Map();
  #pages = new Set();
  #isRunning = false;
  /** The newest messages, by id, with what they said the last time. */
  #window;
  #total = 0;
  /** Messages that were read the last time and that YapYeti had not counted yet. */
  #uncounted = 0;
  #isChanged = false;
  #isRefreshing = false;
  #refreshedAt = 0;
  #slowAt = 0;
  #reloadedAt = 0;
  #isReloadDue = false;
  /** How many wait for the chats. */
  #waiting = 0;

  /** `encode(type, data)` makes the event that the pages get. */
  constructor(api, { cards, pollMs, encode, log }) {
    Object.assign(this, { cards, people: cards.people });
    this.#api = api;
    this.#pollMs = pollMs;
    this.#encode = encode;
    this.#log = log;
  }

  // ---- the pages

  /** `page` has `write(event)`. From `ready` on it does not miss anything, so it is then when it loads the rest. */
  enter(page) {
    this.#pages.add(page);
    page.isNew = true;
    page.write(this.#encode('status', this.status));
    if (!this.#isRunning) void this.#run();
  }

  leave(page) {
    this.#pages.delete(page);
  }

  /** For a page that could not take everything and can again: it loads what it missed. */
  catchUp(page) {
    page.write(this.#encode('status', this.status));
    page.write(this.#encode('reload', {}));
  }

  tell(type, data) {
    const event = this.#encode(type, data);
    for (const page of this.#pages) page.write(event);
  }

  async #run() {
    this.#isRunning = true;
    // Nobody was looking: what is kept is old, and the first answer is where the pages start from.
    this.#window = undefined;
    this.#forgetChats();
    this.#slowAt = 0;
    while (this.#pages.size) {
      await this.#look();
      await wait(this.#pollMs);
    }
    this.status = { ...this.status, yapyeti: 'checking' };
    this.#isRunning = false;
  }

  async #look() {
    try {
      const [whatsapp, newest] = await Promise.all([this.#api.connection(), this.#newest()]);
      const isBack = this.status.yapyeti !== 'ok' || whatsapp !== this.status.whatsapp;
      this.#setStatus({ yapyeti: 'ok', whatsapp });
      if (isBack || Date.now() - this.#slowAt > SLOW_MS) await this.#lookSlowly();
      this.#announce(newest);
    } catch (error) {
      if (!(error instanceof Refusal)) this.#log(`the messages were not read: ${error.code ?? error.name}`);
      this.#setStatus({ yapyeti: error.code === 'refused' ? 'refused' : 'unreachable' });
      return;
    }
    for (const page of this.#pages) {
      if (!page.isNew) continue;
      page.isNew = false;
      page.write(this.#encode('ready', {}));
    }
    const age = Date.now() - this.#refreshedAt;
    if (age > REFRESH_MAX_MS || (this.#isChanged && age > REFRESH_MIN_MS)) void this.#refresh();
  }

  /** What changes little. A failure here does not hide the messages. */
  async #lookSlowly() {
    this.#slowAt = Date.now();
    const [isStopped, history, account] = await Promise.all([
      this.#api.isStopped().catch(() => this.status.sending === 'stopped'),
      this.#api.history().catch(() => this.status.history),
      this.#api.account().catch(() => undefined),
    ]);
    if (account) this.people.own = account.address;
    const closed = this.status.whatsapp === 'disconnected' ? account?.closed : undefined;
    // Everything that came is in its place now.
    if (this.status.history.isArriving && !history.isArriving) this.#isReloadDue = true;
    this.#setStatus({
      // YapYeti also stops them when WhatsApp ends the session, and there the next connection is what resumes them.
      sending: isStopped && this.status.whatsapp === 'connected' ? 'stopped' : 'ok',
      history,
      closed,
      account: account ? { name: account.name, number: account.number } : this.status.account,
    });
  }

  #setStatus(change) {
    const before = JSON.stringify(this.status);
    this.status = { ...this.status, ...change };
    if (JSON.stringify(this.status) !== before) this.tell('status', this.status);
  }

  /** For whoever learns it first, such as a message that was not sent. */
  lookAgain() {
    this.#slowAt = 0;
  }

  // ---- the new messages

  /** The newest ones, back to the last that was known. */
  async #newest() {
    const first = await this.#api.newest();
    const rows = [...first.rows];
    const others = [...first.others];
    const isKnown = ({ rows, others }) => [...rows.map(({ id }) => id), ...others].some((id) => this.#window?.has(id));
    let last = first;
    for (let page = 2; this.#window && last.read === MESSAGES_AT_ONCE && page <= MAX_PAGES_BACK; page++) {
      if (isKnown(last)) break;
      last = await this.#api.newest(page);
      rows.push(...last.rows);
      others.push(...last.others);
    }
    return { rows, others, total: first.total, isWhole: last.read < MESSAGES_AT_ONCE || isKnown(last) };
  }

  #announce({ rows, others, total, isWhole }) {
    const before = this.#window;
    this.#window = new Map([...others.map((id) => [id, '']), ...rows.map((row) => [row.id, markOf(row)])]);
    let added = others.filter((id) => before && !before.has(id)).length;
    for (const row of rows.toReversed()) {
      this.#learn(row);
      if (!before || before.get(row.id) === this.#window.get(row.id)) continue;
      const isNew = !before.has(row.id);
      if (isNew) added++;
      this.#note(row, isNew);
      this.tell('message', { chatId: this.idOf(row.address), message: this.viewOf(row) });
      this.#isChanged = true;
    }
    // Some came with an earlier date, as when the history arrives or after being without a connection.
    // YapYeti counts a moment before it reads, so one that comes in between is counted the next time.
    const expected = this.#total + added;
    if (before && (!isWhole || total > expected + this.#uncounted)) this.#isReloadDue = true;
    this.#uncounted = before ? Math.max(0, expected - total) : 0;
    this.#total = total;
    const every = this.#waiting ? RELOAD_MAX_MS : RELOAD_MIN_MS;
    if (this.#isReloadDue && Date.now() - this.#reloadedAt > every) this.#reload();
  }

  #reload() {
    this.#isReloadDue = false;
    this.#reloadedAt = Date.now();
    this.#forgetChats();
    this.tell('reload', {});
  }

  #learn(row) {
    this.#join(this.people.learn(row), row.address);
  }

  #join(change, address) {
    if (!change) return;
    const main = this.people.mainOf(address);
    const others = this.people.addressesOf(main).filter((one) => one !== main);
    if (change === 'parted') return void (this.#isReloadDue = true);
    for (const other of others) this.tell('joined', { chatId: this.idOf(main), oldId: this.#idFor(other) });
    this.#tellChat(main);
    // Who had a label with both was counted twice.
    if (this.people.addressesOf(main).every((one) => this.people.isKept(one))) this.tellLabels();
  }

  // ---- the chats

  #forgetChats() {
    this.#age++;
    this.#loading = undefined;
    this.#lines.clear();
    this.#read = 0;
    this.#from = Infinity;
  }

  #idFor(address) {
    const id = createHmac('sha256', this.#secret).update(address).digest('base64url').slice(0, 22);
    if (!this.#ids.has(id)) {
      this.#ids.set(id, address);
      if (this.#ids.size > MAX_IDS) this.#ids.delete(this.#ids.keys().next().value);
    }
    return id;
  }

  /** The id of the chat of a person, whichever of the two addresses it is. */
  idOf(address) {
    return this.#idFor(this.people.mainOf(address));
  }

  addressOf(id) {
    const address = this.#ids.get(id);
    if (!address) throw new Refusal(404, 'noChat');
    return this.people.mainOf(address);
  }

  has(id, address) {
    return this.idOf(address) === this.idOf(this.addressOf(id));
  }

  #linesOf(address) {
    return this.people
      .addressesOf(address)
      .map((one) => this.#lines.get(one))
      .filter(Boolean)
      .sort((a, b) => byTime(a.last, b.last));
  }

  /** A chat as the page gets it, with its two addresses in one. */
  chatOf(address) {
    const main = this.people.mainOf(address);
    const lines = this.#linesOf(main);
    const [newest] = lines;
    return {
      id: this.#idFor(main),
      name: lines.find(({ name }) => name)?.name ?? this.cards.nameOf(main),
      number: numberOf(main),
      isGroup: isGroup(main),
      labels: this.cards.labelsOf(main),
      unread: lines.reduce((sum, { unread }) => sum + unread, 0),
      at: newest && newest.last.at * 1_000,
      last: newest && previewOf(this.viewOf(newest.last)),
    };
  }

  #tellChat(address) {
    if (this.#linesOf(address).length) this.tell('chat', this.chatOf(address));
  }

  /** What the team wrote of a person is another thing. Also if the chat is not among the ones that were read. */
  tellCard(id) {
    this.tell('chat', this.chatOf(this.addressOf(id)));
  }

  tellLabels() {
    this.tell('labels', { labels: this.cards.labels() });
  }

  /** The pages are told of the chats that they can have: the ones of a new message, and the ones that were read before. */
  #setLine(line, isTold = this.#lines.has(line.address)) {
    const before = JSON.stringify(this.chatOf(line.address));
    this.#lines.delete(line.address);
    this.#lines.set(line.address, line);
    if (this.#lines.size > MAX_LINES) this.#lines.delete(this.#oldestLine());
    const chat = this.chatOf(line.address);
    this.cards.seeName(line.address, chat.name);
    if (isTold && JSON.stringify(chat) !== before) this.#tellChat(line.address);
  }

  /**
   * A line of YapYeti. If it does not say how many are unread, the ones that came while the panel looked, or one. Its last
   * messages can be here before they are seen as new, so `counted` says which ones are already in `unread`: with a count of
   * YapYeti, all up to its last one, and without it, only that one.
   */
  #setRead(line) {
    const known = this.#lines.get(line.address);
    const isCounted = line.unread ?? !known?.unread;
    const counted = isCounted ? { last: line.last, isAll: line.unread !== undefined } : known?.counted;
    this.#setLine({ ...line, unread: line.unread ?? (known?.unread || 1), counted });
  }

  #oldestLine() {
    let oldest;
    for (const line of this.#lines.values()) if (!oldest || line.last.at < oldest.last.at) oldest = line;
    return oldest.address;
  }

  /** A message that came, before YapYeti says how its chat is. */
  #note(row, isNew) {
    const line = this.#lines.get(row.address) ?? { address: row.address, name: row.name, unread: 0 };
    const isLast = !line.last || row.at >= line.last.at || row.id === line.last.id;
    const { last, isAll } = line.counted ?? {};
    const isCounted = last && (row.id === last.id || (isAll && byTime(row, last) > 0));
    const isOneMore = isNew && !isCounted && row.type !== 'reaction' && !row.isMine;
    const unread = isOneMore ? line.unread + 1 : line.unread;
    this.#setLine({ ...line, unread: isNew && row.isMine ? 0 : unread, last: isLast ? row : line.last }, true);
  }

  /** The chats at the top, again. */
  async #refresh() {
    if (this.#isRefreshing) return;
    this.#isRefreshing = true;
    this.#isChanged = false;
    this.#refreshedAt = Date.now();
    try {
      if (!(await this.#readChats(0, CHATS_PER_PAGE))) this.#isChanged = true;
    } catch {
      this.#isChanged = true; // the state already says that YapYeti does not answer
    } finally {
      this.#isRefreshing = false;
    }
  }

  /** Nothing if the chats were forgotten meanwhile: put with the ones of now, they would hide the ones between them. */
  async #readChats(skip, take) {
    const age = this.#age;
    const answer = await this.#api.chats(skip, take);
    if (age !== this.#age) return undefined;
    for (const row of answer.rows) this.#learn(row.last);
    for (const row of answer.rows) this.#setRead(row);
    return answer;
  }

  /** The next chats that YapYeti has. All who ask at once wait for the same answer. */
  #readMore() {
    if (this.#loading) return this.#loading;
    const loading = (async () => {
      // Some again: the ones that are deleted move the rest.
      const skip = Math.max(0, this.#read - 5);
      const answer = await this.#readChats(skip, CHATS_AT_ONCE);
      if (!answer) return;
      this.#read = skip + answer.read;
      const isAll = answer.read < CHATS_AT_ONCE || this.#lines.size >= MAX_LINES;
      this.#from = isAll ? 0 : Math.min(this.#from, answer.oldest || this.#from);
    })().finally(() => {
      if (this.#loading === loading) this.#loading = undefined;
    });
    return (this.#loading = loading);
  }

  /**
   * The chats after one, which `cursor` names, the newest first. With a label or a query, only the ones that have it, among
   * all that the panel knows: the page has only the first ones, and could not find the rest.
   */
  async list(asked) {
    this.#waiting++;
    try {
      return await this.#list(asked);
    } finally {
      this.#waiting--;
    }
  }

  async #list({ cursor, label, query, signal }) {
    const [, time, id] = /^(\d{1,15})\.([\w-]{22})$/.exec(cursor ?? '') ?? [];
    if ((cursor && !id) || query?.length > MAX_QUERY) throw new Refusal(400, 'badRequest');
    const after = id && { at: Number(time), id };
    const isAsked = label || query ? matcher({ label, query }) : undefined;
    for (;;) {
      // Of somebody with a card there can be no chat, or only one that is older than all of these.
      const known = isAsked ? this.cards.addresses() : [];
      const mains = new Set([...[...this.#lines.keys()].map((address) => this.people.mainOf(address)), ...known]);
      const chats = [...mains]
        .map((address) => this.chatOf(address))
        // One that is older can be here because of a message, and with others before it that nobody has read.
        .filter((chat) => chat.at > this.#from * 1_000 || !this.#from)
        .filter((chat) => !isAsked || isAsked(chat))
        .filter((chat) => !after || (byTime(after, chat) < 0 && chat.id !== after.id))
        .sort(byTime);
      if (chats.length <= CHATS_PER_PAGE && this.#from) {
        await this.#readMore();
        signal?.throwIfAborted();
        continue;
      }
      const page = chats.slice(0, CHATS_PER_PAGE);
      const last = page.at(-1);
      return { chats: page, next: chats.length > page.length ? `${last.at ?? 0}.${last.id}` : null };
    }
  }

  // ---- a conversation

  /**
   * Whether the person has another address. WhatsApp can be asked for it, so once, and only for a chat that is opened.
   * YapYeti also says that there is none when it could not look, so who has no chat is worth another question: `isAgain`.
   */
  async #findOther(address, isAgain = false) {
    if (!isPhone(address) || this.people.otherOf(address) || (this.#asked.has(address) && !isAgain)) return;
    if (!this.#asking.has(address)) this.#asking.set(address, this.#askOther(address));
    await this.#asking.get(address);
  }

  async #askOther(address) {
    let other;
    try {
      other = await this.#api.hiddenAddressOf(numberOf(address));
      this.#asked.set(address, Date.now());
      if (this.#asked.size > MAX_IDS) this.#asked.delete(this.#asked.keys().next().value);
    } catch {
      // Without an answer it is asked again the next time: meanwhile the person can have two chats, and two cards.
    }
    this.#asking.delete(address);
    if (other) this.#join(this.people.join(address, other), address);
  }

  /** The messages of an address, the newest first, with all the ones of the second of `until`. */
  async #messagesUntil(address, until, signal) {
    const rows = [];
    for (let page = 1; ; page++) {
      const part = await this.#api.messagesOf(address, { until, page, signal });
      rows.push(...part.rows);
      if (part.read < MESSAGES_AT_ONCE) return { rows, from: 0 };
      if (part.oldest < (until ?? Infinity) || page === MAX_PAGES_BACK) return { rows, from: part.oldest };
    }
  }

  /** A page of messages, the newest first. The next one can repeat some of this one. */
  async messages(id, cursor, signal) {
    if (cursor && !/^\d{1,10}$/.test(cursor)) throw new Refusal(400, 'badRequest');
    const until = cursor ? Number(cursor) : undefined;
    const address = this.addressOf(id);
    // Not awaited: WhatsApp can take long, and the page is told if there is one.
    if (!cursor) void this.#findOther(address);
    const parts = await Promise.all(
      this.people.addressesOf(address).map((one) => this.#messagesUntil(one, until, signal)),
    );
    // Of an address that has more, what comes before its last one is not known yet, so nothing older is shown.
    let from = Math.max(...parts.map((part) => part.from));
    const found = parts.flatMap((part) => part.rows).sort(byTime);
    let said = 0;
    // With very long ones, fewer: an answer is in the memory until it is read. Whole seconds, as the cursor.
    const last = found.find((row) => (said += row.text?.length ?? 0) > MAX_PAGE_TEXT);
    if (last) from = Math.max(from, last.at);
    const rows = found.filter(({ at }) => at >= from);
    for (const row of rows) this.#learn(row);
    if (!this.#linesOf(address).length) await this.#readLines(address);
    const isEmpty = !found.length && !this.#linesOf(address).length;
    if (isEmpty && Date.now() - this.#asked.get(address) >= ASK_AGAIN_MS) void this.#findOther(address, true);
    return {
      chat: this.chatOf(address),
      messages: rows.map((row) => this.viewOf(row)),
      next: from ? String(from === until ? from - 1 : from) : null,
    };
  }

  /** Somebody who calls: their other address and their chat, which can be an old one. */
  async meet(address) {
    await this.#findOther(address, !this.#linesOf(address).length);
    if (!this.#linesOf(address).length) await this.#readLines(address).catch(() => undefined);
  }

  /** A chat that is not among the ones that were read. */
  async #readLines(address) {
    const rows = await Promise.all(this.people.addressesOf(address).map((one) => this.#api.chatOf(one)));
    for (const row of rows) if (row) this.#setRead(row);
  }

  /** The message of a chat, to ask for its file. */
  async rowOf(id, messageId, signal) {
    this.addressOf(id);
    const row = await this.#api.message(messageId, signal);
    if (!row || !this.has(id, row.address)) throw new Refusal(404, 'noMessage');
    return row;
  }

  /** Whether YapYeti has messages with this person. Whoever only called has a card, and no chat to answer in. */
  async isThere(id) {
    const address = this.addressOf(id);
    if (this.#linesOf(address).length) return true;
    // Their chat can be under the other address, if it was not known until now.
    await this.#findOther(address, true);
    const addresses = this.people.addressesOf(address);
    const parts = await Promise.all(addresses.map((one) => this.#api.messagesOf(one, { size: 1 })));
    return parts.some(({ read }) => read > 0);
  }

  /** Where to write to: the address from which the person wrote the last time, which is the one that is theirs today. */
  async replyAddressOf(id) {
    const address = this.addressOf(id);
    const [one, other] = this.people.addressesOf(address);
    if (!other) return one;
    const lastOf = async (from) => (await this.#api.messagesOf(from, { isMine: false, size: 1 })).rows[0]?.at ?? 0;
    const [first, second] = await Promise.all([lastOf(one), lastOf(other)]);
    return second > first ? other : one;
  }

  /** What the person wrote and is not read, for each address. */
  async unreadOf(id) {
    const address = this.addressOf(id);
    if (!this.#linesOf(address).length) await this.#readLines(address);
    const found = [];
    for (const { address: from, unread } of this.#linesOf(address)) {
      if (!unread) continue;
      const { rows } = await this.#api.messagesOf(from, { isMine: false });
      found.push({ address: from, unread, rows: rows.slice(0, Math.min(unread, MAX_TO_READ)) });
    }
    return found;
  }

  /** Marks it as read. The person sees it. */
  async markRead(id, found) {
    for (const { address, unread, rows } of found ?? (await this.unreadOf(id))) {
      if (rows.length) await this.#api.markRead(rows);
      const now = this.#lines.get(address);
      if (now) this.#setLine({ ...now, unread: Math.max(0, now.unread - unread) });
    }
    this.#isChanged = true;
  }

  // ---- what the page gets

  viewOf(row) {
    const { id, ref, at, isMine, author, state, type, text, file, location, contacts, quoted, to, isEdited } = row;
    return {
      id,
      ref,
      at: at * 1_000,
      isMine,
      type,
      text,
      author: author && { name: author.name, number: author.number },
      state,
      isEdited,
      quoted,
      to,
      location,
      contacts,
      file: file && { ...file, canShow: canShow(type), isTooLarge: file.size > MAX_FILE_BYTES },
    };
  }
}

/** By name or by number. The digits of a name are not looked for in the numbers: “Shop 2” would find all of them. */
function matcher({ label, query = '' }) {
  const words = plain(query.trim());
  const digits = /^[\d\s+().-]+$/.test(query) && query.replace(/\D/g, '');
  return ({ name = '', number, labels }) =>
    (!label || labels.includes(label)) &&
    (!words || plain(name).includes(words) || Boolean(digits && number?.includes(digits)));
}

const previewOf = ({ type, text, isMine, author }) => ({ type, text: text?.slice(0, MAX_PREVIEW), isMine, author });
