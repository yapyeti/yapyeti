/**
 * What the connector asks of a CRM. An adapter is an object with these methods, and nothing else of the connector knows
 * which CRM it is. To add one:
 *
 * 1. A file in `adapters/`, whose name is the value of `CRM`. It exports `fromSettings`, which reads its variables and
 *    gives `{ secrets, create }`. `rest.mjs` has what a REST API needs, and `phones.mjs` how to compare numbers.
 * 2. Its bench in `test/unit/crm-connector-contract.test.ts`, which every adapter has to pass.
 * 3. Its variables in `.env.example`.
 *
 * Who the contact is. There is always a phone number: without it the connector waits, and asks nothing.
 * @typedef {object} Person
 * @property {string} phone Full number with its country code, digits only.
 * @property {string} [name] What the person calls themselves on WhatsApp, already clean.
 * @property {string} [homeCode] Country code of whoever uses the CRM: numbers written there without one are of here.
 *
 * @typedef {object} Contact
 * @property {string} id The one of the CRM.
 * @property {Partial<Person>} person Without phone if it is of somebody else now.
 *
 * @typedef {object} Ad The ad of Facebook or Instagram that the person wrote from.
 * @property {string} [id]
 * @property {string} [title]
 * @property {string} [clickId] `ctwaClid`, what Meta asks for to count the sale.
 *
 * What both kinds of entry have.
 * @typedef {object} Entry
 * @property {string} ref Always the same for the same thing: it is what tells whether it is already in the CRM.
 * @property {string} instance
 * @property {string} title
 * @property {string[]} lines What a person reads, as plain text and in order. It ends with the reference.
 * @property {number} startedAt In milliseconds, as all the times.
 * @property {number} endedAt
 *
 * @typedef {Entry & { received: number, sent: number, ad?: Ad }} Conversation
 *
 * @typedef {'answered' | 'elsewhere' | 'missed' | 'rejected' | 'failed' | 'unknown'} Outcome
 * @typedef {Entry & { direction: 'incoming' | 'outgoing', outcome: Outcome, durationMs?: number, ownNumber?: string }} Call
 *
 * `mayExist`: an earlier try ended without knowing whether it was written. The adapter looks before it writes, or
 * sends the same reference again if whoever receives it is the one that looks.
 * @typedef {{ mayExist?: boolean }} WriteOptions
 *
 * @typedef {{ id: string, name?: string }} Candidate
 * @typedef {{ contact: { id: string, created: boolean } } | { candidates: Candidate[] }} Found
 *
 * @typedef {object} Adapter
 * @property {string} name
 * @property {string} account The address where it writes, without secrets.
 * @property {(person: Person, options?: { except?: string[] }) => Promise<Found>} findOrCreateContact With several that
 *   could be, or one that is not sure, it gives them and chooses none. `except`: the ones that somebody already said
 *   that are not this person.
 * @property {(contact: Contact, conversation: Conversation, options?: WriteOptions) => Promise<{ id: string }>} logConversation
 * @property {(contact: Contact, call: Call, options?: WriteOptions) => Promise<{ id: string }>} logCall
 * @property {(contact: Contact) => Promise<string | undefined>} recordUrl The address that opens the record.
 * @property {(contact: Contact, entry: Written) => Promise<void | { mayRemain?: string }>} removeEntry Takes out what was
 *   logged. That it is no longer there is not an error. `mayRemain`: what can stay without the connector reaching it.
 * @property {boolean} [removesByRef] That `removeEntry` needs only the reference. Then what was left without a contact, as
 *   when somebody deleted it halfway, is also taken out.
 * @property {(contact: Contact, removal: { ref: string }) => Promise<void>} removeContact `ref` is of this time only.
 * @property {boolean} [keepsRemovedContacts] That `removeContact` leaves them in a bin where somebody has to look at them.
 *   Whoever asks to erase a person is told.
 * @property {() => Promise<string | undefined>} accountId Which account the key is of, for not to mix the ids of two.
 *   Nothing if the CRM does not say it.
 * @property {() => Promise<Array<{ what: string, problem?: string }>>} check What can be done with this key and this
 *   address. It only reads, so it does not know whether it can write.
 *
 * Without `id` it is not known whether it was written: it has to be looked for.
 * @typedef {{ kind: 'conversation' | 'call', ref: string, id?: string }} Written
 */

/**
 * Why the CRM did not do it, which decides what happens next:
 * - `wait`: it is down, or asks to go slower. Everything waits.
 * - `key`: it does not accept the key, or the key cannot do this. Everything waits, and `status` says so.
 * - `refused`: it does not want this entry. The others go on.
 * - `gone`: the contact is no longer there. It is looked for again.
 * @typedef {'wait' | 'key' | 'refused' | 'gone'} Reason
 */

export class CrmError extends Error {
  /**
   * @param {Reason} reason
   * @param {string} message Without data of the person: it goes to the log.
   * @param {{ mayBeWritten?: boolean, retryAfterMs?: number, status?: number, isRepeated?: boolean }} [details]
   */
  constructor(reason, message, { mayBeWritten = false, retryAfterMs, status, isRepeated = false } = {}) {
    super(message);
    this.name = 'CrmError';
    this.reason = reason;
    /**
     * The request left and nobody knows how it ended. If an entry takes several requests, also when one of them was
     * done and a later one failed, whatever it answered: to start again would leave it twice.
     */
    this.mayBeWritten = mayBeWritten;
    this.retryAfterMs = retryAfterMs;
    this.status = status;
    /** The CRM already has one with the id that it was given. Only of a CRM that lets others choose the id. */
    this.isRepeated = isRepeated;
  }
}
