// The only file that asks the service: see API.md. What goes wrong comes out as a Problem, with the code of the service.
import { state } from './store.js';

const TIMEOUT_MS = 60_000;

export class Problem extends Error {
  /**
   * `noNetwork`: the answer was lost, so nobody knows if it was done. `gone`: the page no longer wants it. `now` is what there
   * is of something that another person changed.
   */
  constructor(code, { retryAfter, status, now } = {}) {
    super(code);
    Object.assign(this, { code, retryAfter, status, now });
  }
}

let onSignedOut = () => {};
/** What to do when the service says that nobody is in. */
export const whenSignedOut = (work) => (onSignedOut = work);

/** Stops with `signal`, or when it takes too long. */
function limitOf(signal, ms) {
  const limit = new AbortController();
  const stop = () => limit.abort();
  setTimeout(stop, ms);
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  return limit.signal;
}

export async function ask(path, { method = 'GET', body, signal, timeout = TIMEOUT_MS } = {}) {
  const { session } = state;
  try {
    const res = await fetch(`/api/${path}`, {
      method,
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: limitOf(signal, timeout),
    });
    if (res.ok) return res;
    const { error, retryAfter, note, label } = await res.json().catch(() => ({}));
    // Not of an answer that comes late, when the same person or another one is in again.
    if (res.status === 401 && path !== 'login' && session && state.session === session) onSignedOut();
    throw new Problem(typeof error === 'string' ? error : 'failed', {
      retryAfter,
      status: res.status,
      now: note ?? label,
    });
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(signal?.aborted ? 'gone' : 'noNetwork');
  }
}

export async function askJson(path, options) {
  const res = await ask(path, options);
  try {
    return await res.json();
  } catch {
    throw new Problem(options?.signal?.aborted ? 'gone' : 'noNetwork');
  }
}
export const post = (path, body = {}, options) => ask(path, { method: 'POST', body, ...options });
