// A person can write from two addresses: the number, and a private one that WhatsApp gives (LID). YapYeti keeps a chat for
// each. This knows which two are the same person. A wrong pair would show, or answer, a chat of somebody else, so it only
// takes what comes with a message of that person, and with any doubt the two chats stay apart.
import { isHidden, isPhone } from './rows.mjs';

const MAX_PAIRS = 20_000;

export class People {
  /** Each address, to the other one. */
  #pairs = new Map();
  #doubtful = new Set();
  /** The number of the account: it comes beside the address of others in what the account writes. */
  own;

  otherOf(address) {
    return this.#pairs.get(address);
  }

  /** The one that names the person: the number, if it is known. */
  mainOf(address) {
    const other = this.#pairs.get(address);
    return other && isPhone(other) ? other : address;
  }

  addressesOf(address) {
    const other = this.#pairs.get(address);
    return other ? [address, other] : [address];
  }

  /** @returns {'joined' | 'parted' | undefined} what changed */
  learn({ address, other, isMine }) {
    if (isMine || !other) return undefined;
    return this.join(address, other);
  }

  join(one, two) {
    const [phone, hidden] = isPhone(one) ? [one, two] : [two, one];
    if (!isPhone(phone) || !isHidden(hidden) || phone === this.own) return undefined;
    if (this.#pairs.get(phone) === hidden) return undefined;
    const others = [this.#pairs.get(phone), this.#pairs.get(hidden)].filter(Boolean);
    if (others.length) {
      // A number that changed hands, or somebody who changed number: who is who is no longer known.
      for (const address of [phone, hidden, ...others]) {
        this.#pairs.delete(address);
        this.#doubtful.add(address);
      }
      return 'parted';
    }
    if (this.#doubtful.has(phone) || this.#doubtful.has(hidden)) return undefined;
    this.#pairs.set(phone, hidden);
    this.#pairs.set(hidden, phone);
    if (this.#pairs.size > MAX_PAIRS) this.#forget(this.#pairs.keys().next().value);
    if (this.#doubtful.size > MAX_PAIRS) this.#doubtful.delete(this.#doubtful.values().next().value);
    return 'joined';
  }

  #forget(address) {
    this.#pairs.delete(this.#pairs.get(address));
    this.#pairs.delete(address);
  }
}
