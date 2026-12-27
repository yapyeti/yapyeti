import { Refusal } from './refusal.mjs';

/**
 * So much work at once, among everybody and for each person. The rest waits, up to a limit for each one, so nobody fills the
 * memory nor leaves the others without their turn.
 */
export class Turns {
  #busy = 0;
  #waiting = [];
  #people = new Map();

  constructor({ atOnce, perPerson, waiting }) {
    Object.assign(this, { atOnce, perPerson, maxWaiting: waiting });
  }

  /** @returns {Promise<() => void>} what gives the turn back. It can be called twice. */
  take(person, signal) {
    return new Promise((resolve, reject) => {
      if (this.#waiting.filter((one) => one.person === person).length >= this.maxWaiting)
        throw new Refusal(503, 'busy', 2);
      const one = { person, start: () => resolve(this.#start(person)) };
      const leave = () => {
        this.#waiting = this.#waiting.filter((other) => other !== one);
        reject(new Refusal(499, 'gone'));
      };
      if (signal?.aborted) return leave();
      signal?.addEventListener('abort', leave, { once: true });
      this.#waiting.push(one);
      this.#next();
    });
  }

  #start(person) {
    this.#busy++;
    this.#people.set(person, (this.#people.get(person) ?? 0) + 1);
    let isOver = false;
    return () => {
      if (isOver) return;
      isOver = true;
      this.#busy--;
      const left = this.#people.get(person) - 1;
      if (left) this.#people.set(person, left);
      else this.#people.delete(person);
      this.#next();
    };
  }

  #next() {
    while (this.#busy < this.atOnce) {
      const at = this.#waiting.findIndex(({ person }) => (this.#people.get(person) ?? 0) < this.perPerson);
      if (at < 0) return;
      const [one] = this.#waiting.splice(at, 1);
      one.start();
    }
  }
}

/** So many bytes at once, among everybody and for each person: what was answered and is not read yet. */
export class Room {
  #used = 0;
  #people = new Map();

  constructor({ total, perPerson }) {
    Object.assign(this, { total, perPerson });
  }

  /** The first one always fits, or a large answer could never be read. @returns {() => void} what gives the room back */
  take(person, bytes) {
    const own = this.#people.get(person) ?? 0;
    if ((own && own + bytes > this.perPerson) || (this.#used && this.#used + bytes > this.total))
      throw new Refusal(503, 'busy', 2);
    this.#used += bytes;
    this.#people.set(person, own + bytes);
    return () => {
      this.#used -= bytes;
      const left = this.#people.get(person) - bytes;
      if (left) this.#people.set(person, left);
      else this.#people.delete(person);
    };
  }
}
