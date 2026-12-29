import { randomBytes } from 'node:crypto';
import { setTimeout as sleepUntil } from 'node:timers/promises';
import { Lock, TimedLock } from './lock.mjs';
import { variantsOf } from './phones.mjs';
import { LATE_DAYS, Reader } from './reader.mjs';
import { withoutSecrets } from './redact.mjs';
import { Store } from './store.mjs';
import { clockOf } from './texts.mjs';
import { Writer } from './writer.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_READ_PAUSE_MS = 5 * MINUTE;
/** Of what a query took. With many messages YapYeti takes longer, and is asked less. */
const REST = 20;
const IDLE_MS = 1_000;

/** Much more than what is read again. */
const MEMORY = { memoryDays: 4 * LATE_DAYS, waitDays: 30 };

/** What somebody asks for that cannot be done, with what to do. */
export class RequestError extends Error {}

/** The connector of one instance with one CRM. */
export class Connector {
  /**
   * @param {{ settings: any, yapyeti: any, adapter: import('./contract.mjs').Adapter, log?: (line: string) => void,
   *   now?: () => number, sleep?: (ms: number) => Promise<unknown> }} parts
   */
  constructor({ settings, yapyeti, adapter, log = console.log, now = Date.now, sleep }) {
    this.stopping = new AbortController();
    const wait = (ms) => sleepUntil(ms, undefined, { signal: this.stopping.signal }).catch(() => undefined);
    this.sleep = sleep ?? wait;
    this.clean = withoutSecrets(settings.secrets);
    this.log = (line) => log(this.clean(line));
    this.settings = settings;
    this.adapter = adapter;
    this.now = now;

    this.store = new Store(settings.file);
    this.store.bindTo(`${settings.instance} in ${adapter.name} (${adapter.account})`);
    this.lock = new Lock();
    this.readerLock = new TimedLock(this.lock);
    const parts = { settings, store: this.store, now };
    const rest = async (ms) => {
      await this.sleep(ms);
      if (this.isStopping) throw new Error('The connector is stopping');
    };
    this.reader = new Reader({
      ...parts,
      ...{ lock: this.readerLock, yapyeti, clock: clockOf(settings.timeZone), sleep: rest },
    });
    this.writer = new Writer({ ...parts, lock: this.lock, adapter, log: this.log, clean: this.clean });
    // The first time is what says since when: it cannot depend on YapYeti answering.
    this.reader.since();
    /** @type {string | undefined} */
    this.readProblem = undefined;
    this.readAt = 0;
    this.tidiedAt = 0;
  }

  async start() {
    await Promise.all([this.keepReading(), this.keepWriting()]);
    this.store.close();
  }

  /** Lets what it is writing end. */
  stop() {
    this.stopping.abort();
  }

  get isStopping() {
    return this.stopping.signal.aborted;
  }

  async keepReading() {
    for (let failures = 0; !this.isStopping; ) {
      const startedAt = this.readerLock.clock();
      failures = (await this.read()) ? 0 : failures + 1;
      const took = this.readerLock.clock() - startedAt;
      const pause = this.settings.pollMs * 2 ** Math.min(failures, 10);
      await this.sleep(Math.min(Math.max(pause, took * REST), Math.max(MAX_READ_PAUSE_MS, this.settings.pollMs)));
    }
  }

  /** @returns {Promise<boolean>} Whether YapYeti could be read. */
  async read() {
    try {
      await this.reader.poll();
      await this.readerLock.run(() => this.tidy());
      this.readProblem = undefined;
      this.readAt = this.now();
      return true;
    } catch (error) {
      if (this.isStopping) return false;
      const problem = this.clean(problemOf(error));
      if (problem !== this.readProblem) this.log(`YapYeti could not be read, and it will be tried again: ${problem}`);
      this.readProblem = problem;
      return false;
    }
  }

  tidy() {
    const since = this.now() - this.tidiedAt;
    // Less than nothing: the clock went back.
    if (since >= 0 && since < DAY) return;
    this.tidiedAt = this.now();
    this.store.mendTimes(this.now());
    const lost = this.store.tidy(this.now(), this.reader.readUpTo(), MEMORY);
    if (lost)
      this.log(`${lost} things waited ${MEMORY.waitDays} days without knowing whose they are, and are left out`);
  }

  async keepWriting() {
    while (!this.isStopping) if (!(await this.writer.step())) await this.sleep(IDLE_MS);
  }

  // What a person can ask for

  isWell() {
    return !this.readProblem && !this.writer.problem;
  }

  status() {
    const { instance, conversations, calls, text } = this.settings;
    return {
      instance,
      crm: this.adapter.name,
      account: this.adapter.account,
      logs: { conversations, calls, text, since: new Date(this.reader.since()).toISOString() },
      ...this.store.counts(),
      textMayRemain: this.store.textMayRemain(),
      toDecide: this.store.undecided().length,
      readAt: this.readAt ? new Date(this.readAt).toISOString() : null,
      problems: { yapyeti: this.readProblem ?? null, crm: this.writer.problem ?? null },
      errors: this.store.lastErrors(),
    };
  }

  waiting() {
    return this.store.undecided();
  }

  /**
   * By their phone, or by the id that `waiting` gives: whoever had a phone that is of somebody else now has none. The id
   * goes in its own field, so a phone that is cut short is an error and never another person.
   * @param {{ phone?: unknown, person?: unknown }} who
   * @returns {{ phones: string[], people: any[] }} Two at most: a phone can have been read in its two ways.
   */
  peopleOf({ phone, person: id }) {
    if (id !== undefined) {
      if (typeof id !== 'number' || !Number.isSafeInteger(id))
        throw new RequestError('person must be the number that waiting or erase gave');
      const person = this.store.person(id);
      return { phones: person?.phone ? [person.phone] : [], people: person ? [person] : [] };
    }
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 20)
      throw new RequestError('phone must be a full number, with its country code');
    const phones = variantsOf(digits);
    return { phones, people: phones.map((phone) => this.store.findPerson({ phone })).filter(Boolean) };
  }

  knownPerson(who) {
    const [person] = this.peopleOf(who).people;
    if (person) return person;
    throw new RequestError('Nothing of this phone or person has been read since the connector logs');
  }

  /** Somebody says which contact it is, or that it is none of them. */
  decide({ contactId, isNew, ...who }) {
    return this.lock.run(() => {
      const person = this.knownPerson(who);
      if (isNew === true) {
        if (person.contact_id)
          throw new RequestError('This person already has a contact: to change it, say which one with its id');
        if (!person.phone) throw new RequestError('Their phone is of somebody else now: say which contact it is');
        const candidates = JSON.parse(person.candidates ?? '[]').map(({ id }) => id);
        this.store.declineCandidates(person.id, [...JSON.parse(person.declined ?? '[]'), ...candidates]);
      } else if (typeof contactId === 'string' && /^[\w.@+-]{1,100}$/.test(contactId))
        // An earlier try may have created one: it is remembered, to say so if this person asks to be erased.
        this.store.setContact(person.id, contactId, person.maybe_since === null ? 'no' : 'maybe');
      else throw new RequestError('Say which one it is with contactId, or isNew: true if it is none of them');
      return { ok: true };
    });
  }

  async recordUrl(who) {
    const person = this.knownPerson(who);
    if (!person.contact_id) throw new RequestError('This person has no contact in the CRM yet');
    const url = await this.adapter.recordUrl({ id: person.contact_id, person: { phone: person.phone } });
    return { url: url ?? null };
  }

  /**
   * Erases a person: what is waiting, what is remembered, and what was logged in the CRM. The contact, only if it is
   * asked for and the connector created it: the others are not its own. Who had the phone before is another person,
   * so it says who they are and does not choose.
   */
  erase({ contact: withContact = false, ...who }) {
    return this.lock.run(() =>
      this.store.together(() => {
        const { phones, people } = this.peopleOf(who);
        for (const phone of phones) this.store.setErased({ phone }, this.now());

        const ids = people.map(({ id }) => id);
        const formerOwners = phones
          .flatMap((phone) => this.store.formerOwners(phone))
          .filter((id) => !ids.includes(id));
        const before = this.store.counts().toRemove;
        const inDoubt = people.map((person) => this.erasePerson(person, ids, withContact === true));
        return {
          known: people.length > 0,
          toRemove: this.store.counts().toRemove - before,
          mayRemain: inDoubt.includes(true),
          ...(formerOwners.length && { formerOwners: [...new Set(formerOwners)] }),
        };
      }),
    );
  }

  /** @returns {boolean} Whether something of them can be in the CRM: not known, also of others, or in a bin. */
  erasePerson(person, erased, withContact) {
    this.store.setErased({ lid: person.lid }, this.now());
    for (const { phone, until } of this.store.formerPhones(person.id)) this.store.setErased({ phone }, until);

    const entries = this.store.entriesInCrm(person.id);
    const canRemove = (contactId) => Boolean(contactId || this.adapter.removesByRef);
    const isLost = entries.some(({ contact_id: contactId }) => !canRemove(contactId));
    for (const entry of entries) {
      const nextTryAt = entry.maybe_since ? entry.maybe_since + this.settings.settleMs : 0;
      const { kind, ref, crm_id: crmId, contact_id: contactId } = entry;
      if (canRemove(contactId)) this.store.addRemoval({ kind, contactId: contactId ?? '', ref, crmId, nextTryAt });
    }

    const created = this.store.createdContacts(person.id);
    const own = [];
    for (const row of created) {
      const others = this.store.peopleOfContact(row.contact_id).filter((id) => !erased.includes(id));
      // It stays while it is of somebody else, and goes with the last one.
      for (const id of others) this.store.addCreatedContact(id, row.contact_id, row.is_sure);
      if (row.is_sure && !others.length) own.push(row);
    }
    // Its own reference: the same person can be erased again another day.
    for (const { contact_id: contactId } of withContact ? own : [])
      this.store.addRemoval({ kind: 'contact', contactId, ref: `yy-${randomBytes(10).toString('hex')}` });

    this.store.deletePerson(person.id);
    const mayBeCreated = person.maybe_since !== null && !person.contact_id;
    const isInBin = withContact && own.length > 0 && Boolean(this.adapter.keepsRemovedContacts);
    return isLost || mayBeCreated || isInBin || own.length < created.length;
  }
}

/** The errors of the SDK are written to be read, and without the key. Of the others, only the name. */
function problemOf(error) {
  const isOfYapYeti = /^YapYeti/.test(error?.name ?? '');
  return isOfYapYeti ? error.message : `Internal error (${error?.name}, ${error?.code ?? 'no code'})`;
}
