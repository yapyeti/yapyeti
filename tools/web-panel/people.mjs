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
  /** Whether something is written of an address: what is known of it does not make room for the others. */
  isKept = () => false;
  /** Told of the addresses whose pair is another one. */
  onChange = () => undefined;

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

  /** Whether it was said that the address is of one person, and then of another one. */
  isDoubtful(address) {
    return this.#doubtful.has(address);
  }

  /** What was known before the service started. */
  restore(address, other, isDoubtful) {
    if (isDoubtful) this.#doubtful.add(address);
    else if (other) this.join(address, other);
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
      this.#makeRoom(this.#doubtful);
      this.onChange([phone, hidden, ...others]);
      return 'parted';
    }
    if (this.#doubtful.has(phone) || this.#doubtful.has(hidden)) return undefined;
    this.#pairs.set(phone, hidden);
    this.#pairs.set(hidden, phone);
    this.#makeRoom(this.#pairs);
    this.onChange([phone, hidden]);
    return 'joined';
  }

  /** The oldest one goes, of the ones that have nothing written. */
  #makeRoom(known) {
    if (known.size <= MAX_PAIRS) return;
    for (const address of known.keys()) {
      const other = this.#pairs.get(address);
      if (this.isKept(address) || (other && this.isKept(other))) continue;
      known.delete(address);
      if (other) known.delete(other);
      return;
    }
  }
}
