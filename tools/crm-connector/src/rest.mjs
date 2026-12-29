import { CrmError } from './contract.mjs';
import { ask, OutboundError } from './outbound.mjs';

/**
 * Asks a CRM that has a REST API. What is the same for all of them is here, so that an adapter only says what its CRM
 * is like: the pace, what each status means, and whether something was written when there is no answer.
 */

/** The longest that a CRM can ask to wait. To ask again too early costs one request. */
const MAX_WAIT_MS = 60 * 60_000;
/** Too many requests, locked for a moment, or being moved to another place. */
const NOT_NOW = [423, 429, 477];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One request each `gapMs`, for a CRM that takes so many in a minute.
 * @param {number} gapMs
 * @param {{ now?: () => number, sleep?: (ms: number) => Promise<unknown> }} [clock]
 */
export function paceOf(gapMs, { now = Date.now, sleep = pause } = {}) {
  let nextAt = 0;
  return async function turn() {
    // Never more than one turn: the clock can have gone back.
    const at = Math.max(now(), Math.min(nextAt, now() + gapMs));
    nextAt = at + gapMs;
    if (at > now()) await sleep(at - now());
  };
}

/** @returns {any} Nothing if it is not JSON. */
function parsed(text) {
  try {
    return text ? (JSON.parse(text) ?? {}) : {};
  } catch {
    return undefined;
  }
}

/**
 * What the CRM says of its error. `said`: its codes, for the log. Never its message, which can repeat the phone and
 * the name. `waitMs`: how long to wait, if it is not in `retry-after`. `reason` and `mayBeWritten`: if the status means
 * another thing. `isRepeated`: it already has one with this id.
 * @typedef {{ said?: Array<string | undefined>, waitMs?: number, reason?: import('./contract.mjs').Reason,
 *   mayBeWritten?: boolean, isRepeated?: boolean }} Explained
 */

/** @returns {import('./contract.mjs').Reason} */
function reasonOf(status) {
  // A redirect is not followed, because the key would go with it: the address is not the final one.
  if (status === 401 || status === 403 || status < 400) return 'key';
  return NOT_NOW.includes(status) || status >= 500 ? 'wait' : 'refused';
}

/**
 * @param {{ name: string, url: string, headers?: Record<string, string>, turn?: () => Promise<void>,
 *   explain?: (answer: any, status: number) => Explained, allowedHosts?: string[], timeoutMs?: number }} crm `headers`:
 *   where the key goes.
 */
export function restClient({ name, url, headers = {}, turn, explain = () => ({}), allowedHosts, timeoutMs }) {
  const base = url.replace(/\/+$/, '');

  function errorOf(answer, writes) {
    const { status } = answer;
    const explained = explain(parsed(answer.text) ?? {}, status);
    // Something in between can say that it failed when the CRM had already done it.
    const { said = [], waitMs, reason = reasonOf(status), mayBeWritten = status >= 500, isRepeated } = explained;
    const seconds = Number(answer.headers['retry-after']);
    return new CrmError(reason, [`${name} answered ${status}`, ...new Set(said.filter(Boolean))].join(' '), {
      status,
      retryAfterMs: seconds > 0 ? Math.min(seconds * 1000, MAX_WAIT_MS) : waitMs,
      mayBeWritten: writes && mayBeWritten,
      isRepeated,
    });
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {{ body?: object | string, writes?: boolean, headers?: Record<string, string>, anyAnswer?: boolean }}
   *   [options] `writes`: to ask it twice would leave it twice. `anyAnswer`: what it answers does not matter.
   * @returns {Promise<any>} What it answered, as an object.
   */
  return async function call(method, path, { body, writes = false, headers: own, anyAnswer = false } = {}) {
    await turn?.();
    const text = typeof body === 'object' ? JSON.stringify(body) : body;
    /** @type {Record<string, string>} */
    const type = text === undefined ? {} : { 'content-type': 'application/json' };
    const options = { method, headers: { ...headers, ...type, ...own }, body: text, allowedHosts, timeoutMs };
    const answer = await ask(path ? base + path : url, options).catch((error) => {
      if (!(error instanceof OutboundError)) throw error;
      const details = { mayBeWritten: writes && error.sent };
      throw new CrmError(error.blocked ? 'key' : 'wait', `${name}: ${error.message}`, details);
    });

    if (answer.status < 200 || answer.status > 299) throw errorOf(answer, writes);
    const json = parsed(answer.text);
    if (json || anyAnswer) return json ?? {};
    // A page of something in between, with a 200. To read it as nothing found would create everybody again.
    throw new CrmError('wait', `${name} answered something that is not JSON`, { mayBeWritten: writes });
  };
}

/**
 * Nothing if it is not there: without it, a 404 is an answer and not a failure. Unless the adapter knows that the 404 is
 * not of its CRM, and says to wait.
 * @template T
 * @param {Promise<T>} request
 * @returns {Promise<T | undefined>}
 */
export const orMissing = (request) =>
  request.catch((error) => {
    if (error instanceof CrmError && error.status === 404 && error.reason !== 'wait') return undefined;
    throw error;
  });
