import { parsed, textOf, TooLarge } from './answer.js';
import { checkedLimit } from './checks.js';
import { YapYetiError, YapYetiWebhookError } from './errors.js';
import type { ReceivedMessage, WebhookEventName } from './generated.js';
import { MAX_ANSWER_BYTES } from './request.js';

type Common = {
  /** Name of the instance. */
  instance: string;
  /** The URL that you gave. */
  destination?: string;
  /** When it happened, in UTC. */
  date_time?: string;
  /** Address of the account, in the instances of WhatsApp Web that have already connected. */
  sender?: string;
  server_url?: string;
  /**
   * The key of the instance, or `null` if the server does not give it. It opens the account, so it does not come out
   * when you print the event, copy it or turn it into JSON.
   */
  readonly apikey?: string | null;
};

type MessageEvent = Common & {
  event: 'messages.upsert';
  /** `messageType` names the part of `message` that has the content: `imageMessage`, `audioMessage`… */
  data: ReceivedMessage & {
    /** What it replies to, and who it mentions. */
    contextInfo?: { stanzaId?: string; quotedMessage?: unknown; [field: string]: unknown };
  };
};
type OtherEvent = Common & { event: Exclude<WebhookEventName, 'messages.upsert'>; data: unknown };

/** What the server sends to your URL. `event` says what `data` has. */
export type WebhookEvent = MessageEvent | OtherEvent;

type HeaderList = Headers | Record<string, string | string[] | undefined>;

/**
 * The request that arrived: the one of `node:http`, Express or Fastify, a `Request`, or an object with its headers and
 * its body.
 */
export type WebhookRequest =
  | { headers: HeaderList; body?: unknown }
  | (AsyncIterable<Uint8Array> & { headers: HeaderList });

export type WebhookLimits = {
  /** The largest event that is read, in bytes. By default, 64 MB. */
  maxBytes?: number;
};

/** The clocks of two servers are never the same. */
const CLOCK_SECONDS = 60;

function authorizationOf(headers: HeaderList): string {
  if (typeof headers.get === 'function') return headers.get('authorization') ?? '';
  const [, value] = Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization') ?? [];
  return typeof value === 'string' ? value : '';
}

const bytesOf = (base64url: string) =>
  Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
const readPart = (part: string) =>
  parsed(new TextDecoder().decode(bytesOf(part)))?.value as Record<string, unknown> | null | undefined;

/** The token that the server makes with `jwt_key`: HS256, for ten minutes. */
async function isToken(token: string, jwtKey: string): Promise<boolean> {
  const parts = /^([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(token);
  if (!parts) return false;
  const [, head = '', claims = '', signature = ''] = parts;
  try {
    // Always HS256, whatever the token says of itself.
    const encoder = new TextEncoder();
    const algorithm = { name: 'HMAC', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('raw', encoder.encode(jwtKey), algorithm, false, ['verify']);
    const signed = encoder.encode(`${head}.${claims}`);
    if (!(await crypto.subtle.verify('HMAC', key, bytesOf(signature), signed))) return false;

    const { exp, action } = readPart(claims) ?? {};
    return action === 'webhook' && typeof exp === 'number' && exp + CLOCK_SECONDS > Date.now() / 1000;
  } catch {
    // It is not base64.
    return false;
  }
}

/** What arrived: a framework may have read it already, whole or as JSON. */
async function contentOf(request: WebhookRequest, maxBytes: number): Promise<unknown> {
  const body = 'body' in request ? request.body : undefined;
  if (body instanceof ReadableStream) return textOf(body, maxBytes);
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body !== undefined && body !== null) return body;
  if (!(Symbol.asyncIterator in request)) return undefined;

  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.byteLength;
    // The rest is read and left: to stop here would cut the connection, and the server would not get the answer.
    if (bytes > maxBytes) text = '';
    else text += decoder.decode(chunk, { stream: true });
  }
  if (bytes > maxBytes) throw new TooLarge();
  return text + decoder.decode();
}

/**
 * Reads an event without checking who sends it: whoever knows your URL can make one up. It is for the global webhook
 * of the server (`WEBHOOK_GLOBAL_URL`), which goes with nothing to check. For the others, `readWebhook`.
 */
export async function readUncheckedWebhook(
  request: WebhookRequest,
  { maxBytes = MAX_ANSWER_BYTES }: WebhookLimits = {},
): Promise<WebhookEvent> {
  checkedLimit('maxBytes', maxBytes);
  let content: unknown;
  try {
    content = await contentOf(request, maxBytes);
  } catch (error) {
    // With 413, the server would send it ten times.
    if (error instanceof TooLarge) throw new YapYetiWebhookError('The event is larger than `maxBytes`', 422);
    throw new YapYetiWebhookError('The event did not arrive whole', 400);
  }

  const event = (typeof content === 'string' ? parsed(content)?.value : content) as WebhookEvent | null | undefined;
  if (typeof event?.event !== 'string' || typeof event.instance !== 'string') {
    throw new YapYetiWebhookError('What arrived is not an event of YapYeti', 400);
  }
  const { apikey, ...shown } = event;
  return Object.defineProperty(shown, 'apikey', { value: apikey }) as WebhookEvent;
}

/**
 * Checks that an event comes from your server, and reads it. `jwtKey` is the text that you gave in
 * `headers: { jwt_key }` of `events.setWebhook`: with it, the server sends a token with each event.
 *
 * The token says who sends, and lasts ten minutes. It does not sign the content: receive the events by HTTPS.
 */
export async function readWebhook(
  request: WebhookRequest,
  { jwtKey, ...limits }: WebhookLimits & { jwtKey: string | undefined },
): Promise<WebhookEvent> {
  if (!jwtKey) throw new YapYetiError('`jwtKey` is missing: without it, nobody knows who sends the events');

  // Before reading the body: it can be large, and of anybody.
  const [scheme = '', token = ''] = authorizationOf(request.headers).split(' ');
  if (scheme.toLowerCase() !== 'bearer' || !(await isToken(token, jwtKey))) {
    throw new YapYetiWebhookError('The event has no token, or it is wrong or old', 401);
  }
  return readUncheckedWebhook(request, limits);
}
