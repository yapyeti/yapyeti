import { parsed, refusalOf, textOf, TooLarge, wasNotReady } from './answer.js';
import { checkedKey, checkedLimit, checkedPart, checkedUrl, MAX_TIMER_MS, withoutKey } from './checks.js';
import { deadlineOf } from './deadline.js';
import { YapYetiApiError, YapYetiConnectionError } from './errors.js';

const MB = 1024 * 1024;
/** A send can wait almost a minute for its turn, and to hang up cancels it: docs/send-limits.md. */
const TIMEOUT_MS = 90_000;
export const MAX_ANSWER_BYTES = 64 * MB;
/** An error is short. */
const MAX_ERROR_BYTES = MB;
const MAX_RETRIES = 2;
const FIRST_WAIT_MS = 250;
const CAN_PASS = [429, 502, 503, 504];
/** With these the request did not even leave. */
const NEVER_LEFT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];

export type RequestOptions = {
  /** Cancels the request. */
  signal?: AbortSignal;
  /** The longest that this call can take, in milliseconds. */
  timeoutMs?: number;
  /** The largest answer that is read, in bytes. */
  maxAnswerBytes?: number;
};

export type YapYetiOptions = {
  /** Address of the server, such as `https://whatsapp.example.com`. */
  url: string | undefined;
  /** The key of an instance. The global key, only to create instances and for what the key of an instance cannot do. */
  apiKey: string | undefined;
  /** The longest that a call can take, with its repeats, in milliseconds. By default, 90000. */
  timeoutMs?: number;
  /**
   * How many times a request that only reads is repeated when it fails. By default, 2. The others only are when the server
   * says that it was not ready and did nothing.
   */
  maxRetries?: number;
  /** The largest answer that is read, in bytes. By default, 64 MB. */
  maxAnswerBytes?: number;
  /** Send the key without encryption to a server that is not this computer. Only for a network that is yours. */
  allowHttp?: boolean;
  /** Another `fetch`: to go through a proxy, or to add headers. It has to obey `signal`, or no limit of time works. */
  fetch?: typeof fetch;
};

export type Route = {
  route: string;
  /** It takes fields: they go before the options. */
  data?: true;
  /** The fields that go in the address, in a request that also has a body. */
  query?: readonly string[];
  /** It changes nothing, so it can be repeated. */
  reads?: true;
  /** It answers with a text. */
  text?: true;
};

type Data = Record<string, unknown>;
type Request = { method: string; address: string; body: string | undefined };

/** What goes in the request, from the arguments of the method: the names, the fields and the options. */
function requestOf(
  { route, data: hasData, query = [] }: Route,
  args: unknown[],
): Request & { options: RequestOptions } {
  const [method = '', path = ''] = route.split(' ');
  const names = [...path.matchAll(/{(\w+)}/g)].map(([, name]) => name);
  // The instance goes first in the arguments, whatever its place in the path.
  const ordered = [...names].sort((a, b) => Number(b === 'instanceName') - Number(a === 'instanceName'));
  const address = path.replace(/{(\w+)}/g, (_, name: string) => checkedPart(name, args[ordered.indexOf(name)]));

  const rest = args.slice(names.length);
  const data = (hasData ? rest.shift() : undefined) as Data | undefined;
  const fields = Object.entries(data ?? {}).filter(([, value]) => value !== undefined);
  const isInAddress = ([name]: [string, unknown]) => method === 'GET' || query.includes(name);
  const search = new URLSearchParams(fields.filter(isInAddress).map(([name, value]) => [name, String(value)]));
  const inBody = fields.filter((field) => !isInAddress(field));
  // A route that takes fields always gets an object, unless all of them go in the address.
  const hasBody = hasData && method !== 'GET' && (inBody.length > 0 || !query.length);

  return {
    method,
    address: search.size ? `${address}?${search}` : address,
    body: hasBody ? JSON.stringify(Object.fromEntries(inBody)) : undefined,
    options: (rest[0] ?? {}) as RequestOptions,
  };
}

/** The status already says enough: what does not fit is left. */
const errorTextOf = ({ body }: Response) =>
  textOf(body, MAX_ERROR_BYTES).catch((error) => {
    if (error instanceof TooLarge) return '';
    throw error;
  });

const codeOf = (error: unknown): string | undefined => {
  const { cause, code } = (error ?? {}) as { cause?: { code?: unknown }; code?: unknown };
  return [cause?.code, code].find((one) => typeof one === 'string') as string | undefined;
};

/** Makes the requests of a client. The key stays inside: no object that somebody can print has it. */
export function callerOf(options: YapYetiOptions) {
  const base = checkedUrl(options.url, options.allowHttp === true);
  const key = checkedKey(options.apiKey);
  const cleaner = withoutKey(key);
  const send = options.fetch ?? ((input, init) => fetch(input, init));

  async function once(route: Route, { method, address, body }: Request, signal: AbortSignal, maxBytes: number) {
    const failed = (reason: 'redirect' | 'not-json', message: string) =>
      new YapYetiConnectionError(`${route.route}: ${cleaner.clean(message)}`, reason, !route.reads);

    const answer = await send(base + address, {
      method,
      headers: { apikey: key, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body,
      signal,
      // `fetch` would take the key to wherever the answer says.
      redirect: 'manual',
    });
    if (answer.type === 'opaqueredirect' || (answer.status >= 300 && answer.status < 400)) {
      answer.body?.cancel().catch(() => undefined);
      const to = URL.parse(answer.headers.get('location') ?? '', base + address)?.origin ?? 'another address';
      throw failed('redirect', `the server redirects to ${to}, and the key does not go there. Write the final address`);
    }

    if (!answer.ok) throw refusalOf(answer, await errorTextOf(answer), route, cleaner);

    const text = await textOf(answer.body, maxBytes);
    if (route.text) return text;
    // Some routes answer 200 with nothing.
    if (!text) return undefined;
    const json = parsed(text);
    if (json) return json.value;
    const type = answer.headers.get('content-type') ?? 'no type';
    throw failed('not-json', `the answer is not JSON, but ${type}. Is \`url\` the address of YapYeti?`);
  }

  /** The error that goes out. What `fetch` throws can have anything inside, so only its code is kept. */
  function errorOf(error: unknown, { route, reads }: Route, ended: 'timeout' | 'aborted' | undefined, limit: string) {
    if (error instanceof YapYetiApiError || error instanceof YapYetiConnectionError) return error;
    const unknown = !reads;
    if (ended === 'timeout') return new YapYetiConnectionError(`${route}: no answer in ${limit}`, 'timeout', unknown);
    if (ended) return new YapYetiConnectionError(`${route}: cancelled`, 'aborted', unknown);
    if (error instanceof TooLarge) {
      const message = `${route}: the answer is larger than \`maxAnswerBytes\`, and was not read whole`;
      return new YapYetiConnectionError(message, 'too-large', unknown);
    }
    const code = codeOf(error);
    const message = `${route}: the server was not reached, or it cut the connection${code ? ` (${code})` : ''}`;
    return new YapYetiConnectionError(message, 'network', unknown && !NEVER_LEFT.includes(code ?? ''), code);
  }

  /** How long to wait before the next try, or nothing if there should not be one. */
  function pauseAfter(error: YapYetiApiError | YapYetiConnectionError, attempt: number): number | undefined {
    if (error instanceof YapYetiConnectionError) {
      if (error.reason !== 'network') return undefined;
    } else if (!CAN_PASS.includes(error.status)) return undefined;
    // Not all at once, if many fail together. Never before what the server asks for.
    else if (error.retryAfter !== undefined) return error.retryAfter * 1000 * (1 + Math.random() / 5);
    return FIRST_WAIT_MS * 2 ** attempt * (0.5 + Math.random());
  }

  return async function call(route: Route, args: unknown[]): Promise<unknown> {
    const { options: own, ...request } = requestOf(route, args);
    const timeoutMs = checkedLimit('timeoutMs', own.timeoutMs ?? options.timeoutMs ?? TIMEOUT_MS, MAX_TIMER_MS);
    const maxBytes = checkedLimit('maxAnswerBytes', own.maxAnswerBytes ?? options.maxAnswerBytes ?? MAX_ANSWER_BYTES);
    const retries = options.maxRetries ?? MAX_RETRIES;
    if (own.signal?.aborted) throw new YapYetiConnectionError(`${route.route}: cancelled`, 'aborted', false);

    const deadline = deadlineOf(timeoutMs, own.signal);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await once(route, request, deadline.signal, maxBytes);
        } catch (thrown) {
          const error = errorOf(thrown, route, deadline.ended(), `${timeoutMs} ms`);
          const canRepeat = route.reads || wasNotReady(error);
          const pause = canRepeat && attempt < retries ? pauseAfter(error, attempt) : undefined;
          if (pause === undefined || !deadline.fits(pause)) throw error;
          await deadline.wait(pause);
          // What is repeated either only reads, or was not started.
          if (deadline.ended())
            throw errorOf(undefined, { ...route, reads: true }, deadline.ended(), `${timeoutMs} ms`);
        }
      }
    } finally {
      deadline.stop();
    }
  };
}
