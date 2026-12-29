// Who can use the panel: their passwords, their sessions, and the brake on guessing.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const COST = 32_768; // 32 MB and some 50 ms for each try
const KEY_BYTES = 32;
const MAX_CHECKS = 4; // at the same time: each one takes 32 MB
const NAME = '[a-z0-9][a-z0-9._-]{0,31}';
const USER = new RegExp(`^(${NAME}):scrypt:(\\d{4,7}):([\\w-]{22}):([\\w-]{43})$`);

export const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;

const hash = (password, salt, cost) =>
  derive(password.normalize('NFKC'), salt, KEY_BYTES, { N: cost, r: 8, p: 1, maxmem: 256 * cost * 8 });

/** The line for PANEL_USERS. Without `$`, which Docker Compose would take for a variable. */
export async function userLine(name, password) {
  if (!new RegExp(`^${NAME}$`).test(name)) throw new Error('The name takes a-z, 0-9, ".", "_" and "-", up to 32');
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD)
    throw new Error(`The password takes from ${MIN_PASSWORD} to ${MAX_PASSWORD} characters`);
  const salt = randomBytes(16);
  return `${name}:scrypt:${COST}:${salt.toString('base64url')}:${(await hash(password, salt, COST)).toString('base64url')}`;
}

/** Throws without showing what is wrong: it could be a password that somebody wrote there as it is. */
export function parseUsers(text = '') {
  const users = new Map();
  for (const [at, line] of text
    .split(/[\s,]+/)
    .filter(Boolean)
    .entries()) {
    const [, name, cost, salt, key] = USER.exec(line) ?? [];
    const isPowerOfTwo = Number.isInteger(Math.log2(Number(cost)));
    if (!name || !isPowerOfTwo || cost < 16_384 || cost > 1_048_576)
      throw new Error(`User ${at + 1} of PANEL_USERS is not a line of "npm run user"`);
    if (users.has(name)) throw new Error(`User ${at + 1} of PANEL_USERS is repeated`);
    users.set(name, { cost: Number(cost), salt: Buffer.from(salt, 'base64url'), key: Buffer.from(key, 'base64url') });
  }
  if (!users.size) throw new Error('PANEL_USERS has nobody: make a user with "npm run user"');
  return users;
}

/** Counts what each key does in a while. */
export class Brake {
  #counts = new Map();

  constructor(max, windowMs) {
    Object.assign(this, { max, windowMs });
  }

  /** Seconds to wait, or 0. */
  wait(key) {
    const count = this.#counts.get(key);
    const left = count ? count.until - Date.now() : 0;
    return left > 0 && count.times >= this.max ? Math.ceil(left / 1_000) : 0;
  }

  add(key) {
    const now = Date.now();
    // Those that are over go away here, so a stranger cannot fill the memory for longer than the window.
    if (this.#counts.size > 1_000)
      for (const [other, { until }] of this.#counts) if (until <= now) this.#counts.delete(other);
    const count = this.#counts.get(key);
    if (count?.until > now) count.times++;
    else this.#counts.set(key, { times: 1, until: now + this.windowMs });
  }

  forgive(key) {
    const count = this.#counts.get(key);
    if (count) count.times--;
  }
}

/** So many at once, and then so many a second. */
export class Allowance {
  #left;
  #at = performance.now();

  constructor(atOnce, perSecond) {
    Object.assign(this, { atOnce, perSecond });
    this.#left = atOnce;
  }

  /** Whether one more fits. */
  take() {
    const now = performance.now();
    this.#left = Math.min(this.atOnce, this.#left + ((now - this.#at) / 1_000) * this.perSecond);
    this.#at = now;
    if (this.#left < 1) return false;
    this.#left--;
    return true;
  }
}

const WINDOW_MS = 15 * 60_000;
const KNOWN_MS = 30 * 24 * 3_600_000;
const MAX_KNOWN = 1_000;

export class Door {
  #users;
  /** The names whose password is being checked. One each: who signs in without end does not take the place of others. */
  #checking = new Set();
  #byAddress = new Brake(10, WINDOW_MS);
  // Higher, so that whoever knows a name cannot easily keep that person out.
  #byUser = new Brake(50, WINDOW_MS);
  // Whoever has a lot of IPv6 addresses would otherwise have as many tries, and keep every check busy.
  #byNetwork = new Brake(40, WINDOW_MS);
  /** Who came in from where: the wrong passwords of others with that name do not keep them out there. */
  #known = new Map();

  constructor(users) {
    this.#users = users;
  }

  /** `{ user }`, or `{ status, retryAfter }` if they do not come in. */
  async enter(name, password, address) {
    const user = typeof name === 'string' ? name.trim().toLowerCase().slice(0, 64) : '';
    const network = address.includes(':') ? address.split(':').slice(0, 3).join(':') : address;
    const place = `${user} ${address}`;
    const isKnown = this.#known.get(place) > Date.now();
    const wait = Math.max(
      this.#byAddress.wait(address),
      isKnown ? 0 : Math.max(this.#byNetwork.wait(network), this.#byUser.wait(user)),
    );
    if (wait) return { status: 429, retryAfter: wait };
    if (this.#checking.has(user) || this.#checking.size >= MAX_CHECKS) return { status: 503, retryAfter: 1 };
    // Counted before the check: many tries at once would all see the count of before.
    this.#checking.add(user);
    this.#byAddress.add(address);
    this.#byNetwork.add(network);
    this.#byUser.add(user);
    try {
      if (!(await this.#matches(user, password))) return { status: 401 };
    } finally {
      this.#checking.delete(user);
    }
    this.#byAddress.forgive(address);
    this.#byNetwork.forgive(network);
    this.#byUser.forgive(user);
    this.#known.delete(place);
    this.#known.set(place, Date.now() + KNOWN_MS);
    if (this.#known.size > MAX_KNOWN) this.#known.delete(this.#known.keys().next().value);
    return { user };
  }

  async #matches(name, password) {
    const known = this.#users.get(name);
    // An unknown name takes as long as a known one, so the time does not tell who is there.
    const { cost, salt, key } = known ?? this.#users.values().next().value;
    const isPossible = typeof password === 'string' && password.length <= MAX_PASSWORD;
    const given = await hash(isPossible ? password : '', salt, cost);
    return timingSafeEqual(given, key) && isPossible && !!known;
  }
}

const MAX_SESSIONS_PER_USER = 20;
/** Who is speaking when their time is over can go on until they hang up. Not without end. */
export const CALL_EXTRA_MS = 3_600_000;
export const MAX_PAGES_PER_USER = 10;
// What a person asks for with buttons. All their sessions and pages share it, so opening another one does not give more.
const ASKS_AT_ONCE = 60;
const ASKS_PER_SECOND = 5;
const idOf = (token) => createHash('sha256').update(token).digest('hex');

/** The sessions live in memory: a restart asks everybody for the password again. */
export class Sessions {
  #sessions = new Map();
  /** What all the sessions of a user share. They are the ones of PANEL_USERS, so there are never many. */
  #people = new Map();

  constructor(maxAgeMs, callsPerMinute) {
    Object.assign(this, { maxAgeMs, callsPerMinute });
  }

  #person(user) {
    let person = this.#people.get(user);
    if (!person) {
      const asks = new Allowance(ASKS_AT_ONCE, ASKS_PER_SECOND);
      const calls = new Allowance(this.callsPerMinute, this.callsPerMinute / 60);
      this.#people.set(user, (person = { asks, calls, pages: 0 }));
    }
    return person;
  }

  open(user) {
    const token = randomBytes(32).toString('base64url');
    const own = [...this.#sessions.values()].filter((session) => session.user === user);
    if (own.length >= MAX_SESSIONS_PER_USER) this.close(own[0]);
    const id = idOf(token);
    const person = this.#person(user);
    this.#sessions.set(id, { id, user, person, expiresAt: Date.now() + this.maxAgeMs, pages: new Set() });
    return token;
  }

  find(token) {
    const session = token && this.#sessions.get(idOf(token));
    return session && !this.isOver(session) ? session : undefined;
  }

  isOver({ closed, expiresAt, pages }) {
    const late = Date.now() - expiresAt;
    return closed || late >= CALL_EXTRA_MS || (late >= 0 && ![...pages].some((page) => page.call));
  }

  /** Signs out, with its calls. */
  close(session) {
    session.closed = true;
    this.#sessions.delete(session.id);
    session.pages.forEach((page) => page.signOut());
  }

  /** Ends the ones whose time is over. */
  sweep() {
    for (const session of this.#sessions.values()) {
      if (!this.isOver(session)) continue;
      session.pages.forEach((page) => page.signOut());
      if (!session.pages.size) this.#sessions.delete(session.id);
    }
  }
}
