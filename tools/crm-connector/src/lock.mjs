/**
 * One thing at a time, in order. While the CRM answers, the person whose contact it is creating cannot be joined with
 * another one, nor erased.
 */
export class Lock {
  constructor() {
    /** @type {Promise<unknown>} */
    this.last = Promise.resolve();
  }

  /** @template T @param {() => T | Promise<T>} work @returns {Promise<T>} */
  run(work) {
    const mine = this.last.then(work);
    this.last = mine.catch(() => undefined);
    return mine;
  }
}

/**
 * The same lock, for the one who reads. It rests in proportion to what YapYeti takes to answer, and what it waits here
 * is for the CRM: some of them give only one request each second. Nor do its own rests count: a rest would make the next
 * one longer.
 */
export class TimedLock {
  /** @param {Lock} lock */
  constructor(lock) {
    this.lock = lock;
    this.waitedMs = 0;
  }

  /** @template T @param {() => T | Promise<T>} work @returns {Promise<T>} */
  run(work) {
    const askedAt = performance.now();
    return this.lock.run(() => {
      this.waitedMs += performance.now() - askedAt;
      return work();
    });
  }

  /** @param {() => Promise<unknown>} sleep */
  async rest(sleep) {
    const startedAt = performance.now();
    await sleep();
    this.waitedMs += performance.now() - startedAt;
  }

  /** To measure how long something takes, without what was waited. */
  clock() {
    return performance.now() - this.waitedMs;
  }
}
