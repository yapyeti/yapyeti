import { CrmError } from './contract.mjs';
import { countryCodeOf } from './phones.mjs';

/**
 * Takes what the reader left to the CRM. Each thing is written once: before asking the CRM for anything, the memory
 * notes that it may be written, and only takes the note back if the CRM says that it is not. If the note is still there
 * after a cut, the connector waits until the CRM can find what is new, and looks before it writes.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FIRST_PAUSE_MS = 2_000;
const MAX_PAUSE_MS = 5 * MINUTE;
const MAX_ENTRY_PAUSE_MS = 10 * MINUTE;
const KEY_PAUSE_MS = 5 * MINUTE;
const MAX_REFUSED_PAUSE_MS = 24 * HOUR;
/** Somebody can have joined the two contacts in the CRM. */
const LOOK_AGAIN_MS = HOUR;
/** Nothing asks to wait more. If it seems so, the clock went back. */
const MAX_WAIT_MS = HOUR;

const growing = (first, times, most) => Math.min(first * 2 ** Math.min(times, 30), most);

export class Writer {
  /**
   * @param {{ adapter: import('./contract.mjs').Adapter, store: import('./store.mjs').Store,
   *   lock: import('./lock.mjs').Lock, settings: { settleMs: number, homeCode?: string },
   *   log: (line: string) => void, clean: (text: string) => string, now: () => number }} parts
   */
  constructor({ adapter, store, lock, settings, log, clean, now }) {
    this.adapter = adapter;
    this.store = store;
    this.lock = lock;
    this.settings = settings;
    this.log = log;
    this.clean = clean;
    this.now = now;
    this.pausedUntil = 0;
    this.failures = 0;
    this.isAccountKnown = false;
    this.hasFailedToRemove = false;
    /** @type {string | undefined} What is wrong with the CRM now, for whoever asks how it goes. */
    this.problem = undefined;
  }

  /** Writes one thing. @returns {Promise<boolean>} Whether there was something to do. */
  step() {
    return this.lock.run(async () => {
      const pause = this.pausedUntil - this.now();
      if (pause > 0 && pause <= MAX_WAIT_MS) return false;
      const removal = this.store.nextRemoval(this.now());
      // What is to be removed goes first, but if it fails the others have their turn: there can always be one to try again.
      const isTurnOfEntries = !removal || this.hasFailedToRemove;
      const entry = isTurnOfEntries ? this.store.nextEntry(this.now(), this.settings.settleMs) : undefined;
      this.hasFailedToRemove = false;
      if (entry) await this.attempt('entries', entry, () => this.write(entry));
      else if (removal) this.hasFailedToRemove = !(await this.attempt('removals', removal, () => this.remove(removal)));
      return Boolean(removal || entry);
    });
  }

  /** @returns {Promise<boolean>} Whether it went well. */
  async attempt(table, row, work) {
    try {
      await this.knowAccount();
      await work();
      this.failures = 0;
      this.problem = undefined;
      return true;
    } catch (error) {
      this.failed(table, row, error);
      return false;
    }
  }

  /** With a key of another account, the ids that are remembered would be of other people. */
  async knowAccount() {
    if (this.isAccountKnown) return;
    const account = await this.adapter.accountId();
    if (account) {
      const known = this.store.meta('account') ?? this.store.setMeta('account', account);
      if (known !== account)
        throw new CrmError('key', 'This key is of another account of the CRM. Use another DATABASE_FILE');
    } else
      this.log('The CRM does not say which account this key is of. For another account, use another DATABASE_FILE');
    this.isAccountKnown = true;
  }

  personFor({ phone, name }) {
    const own = this.store.meta('own_number');
    return {
      phone: phone ?? undefined,
      name: name ?? undefined,
      homeCode: this.settings.homeCode ?? (own && countryCodeOf(own)),
    };
  }

  async write(entry) {
    const row = this.store.person(entry.person_id);
    const data = JSON.parse(entry.data);
    // Their number can have appeared after they asked to be erased.
    if (this.store.isErased(row, data.startedAt)) return this.store.dropEntry(entry.id);

    const mayExist = entry.maybe_since !== null;
    const contactId = (mayExist && entry.contact_id) || row.contact_id || (await this.findContact(row));
    if (!contactId) return;

    const contact = { id: contactId, person: this.personFor(row) };
    const write = entry.kind === 'call' ? this.adapter.logCall : this.adapter.logConversation;
    this.store.setMaybeWritten(entry.id, { contactId, since: this.now() });
    try {
      const { id } = await write(contact, data, { mayExist });
      this.store.setWritten(entry.id, id);
    } catch (error) {
      // That this try did not write it says nothing of the one before.
      const isKnown = error instanceof CrmError && !error.mayBeWritten && !mayExist;
      if (isKnown) this.store.setMaybeWritten(entry.id, undefined);
      if (error?.reason === 'gone') {
        // If somebody joined it with another contact, what was written is there.
        if (mayExist) this.store.setMaybeWritten(entry.id, { since: entry.maybe_since });
        this.store.forgetContact(row.id);
      }
      throw error;
    }
  }

  /** @returns {Promise<string | undefined>} Nothing if a person has to choose. */
  async findContact(row) {
    const mayExist = row.maybe_since !== null;
    this.store.setMaybeContact(row.id, this.now());
    let found;
    try {
      const except = JSON.parse(row.declined ?? '[]');
      found = await this.adapter.findOrCreateContact(this.personFor(row), { except });
    } catch (error) {
      if (error instanceof CrmError && !error.mayBeWritten && !mayExist) this.store.setMaybeContact(row.id, null);
      throw error;
    }

    // The phone was of somebody else before, and the contact that has it can be of either.
    if ('contact' in found && !found.contact.created && row.is_new_owner)
      found = { candidates: [{ id: found.contact.id }] };

    if ('contact' in found) {
      const { id, created } = found.contact;
      this.store.setContact(row.id, id, created ? 'yes' : mayExist ? 'maybe' : 'no');
      return id;
    }
    // One of them can be what an earlier try created: it is remembered, to say so if this person asks to be erased.
    if (mayExist) for (const { id } of found.candidates) this.store.addCreatedContact(row.id, id, false);
    this.store.setCandidates(row.id, found.candidates, this.now() + LOOK_AGAIN_MS);
    if (!row.candidates) this.log(`Several contacts can be the same person. Choose one: see "waiting" (${row.id})`);
    return undefined;
  }

  async remove({ id, kind, contact_id: contactId, ref, crm_id: crmId }) {
    const contact = { id: contactId, person: {} };
    let left;
    if (kind !== 'contact') {
      left = await this.adapter.removeEntry(contact, { kind, ref, id: crmId ?? undefined });
    } else {
      const users = this.store.peopleOfContact(contactId);
      // They wrote again before it was removed, and what they wrote is in it. It is still of the connector.
      for (const user of users) this.store.addCreatedContact(user, contactId, true);
      if (!users.length) await this.adapter.removeContact(contact, { ref });
    }
    this.store.endRemoval(id, Boolean(left?.mayRemain));
    if (left?.mayRemain) this.log(left.mayRemain);
  }

  failed(table, { id, attempts }, error) {
    const isCrm = error instanceof CrmError;
    // What is not of the CRM is a fault of this program: its message can have anything.
    const said = this.clean(isCrm ? error.message : `Internal error (${error?.name})`);
    const reason = isCrm ? error.reason : 'refused';
    const now = this.now();

    if (reason === 'refused' || reason === 'gone') {
      const wait = reason === 'gone' ? MINUTE : growing(MINUTE, attempts, MAX_REFUSED_PAUSE_MS);
      this.store.postpone(table, id, now + wait, said);
      return this.log(`Not written, and it will be tried again: ${said}`);
    }

    const pause = growing(FIRST_PAUSE_MS, this.failures++, MAX_PAUSE_MS);
    this.pausedUntil = now + (error.retryAfterMs ?? (reason === 'key' ? KEY_PAUSE_MS : pause));
    // To the back of the queue: if it is only this one that fails, the others go on.
    if (reason === 'wait') this.store.postpone(table, id, now + growing(pause, attempts, MAX_ENTRY_PAUSE_MS), said);
    if (said !== this.problem) this.log(`The CRM does not take anything now: ${said}`);
    this.problem = said;
  }
}
