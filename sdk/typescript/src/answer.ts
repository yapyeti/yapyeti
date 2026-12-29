import { YapYetiApiError, type YapYetiError } from './errors.js';

export class TooLarge extends Error {}

/** Reads it whole. The bytes are counted once decompressed, whatever the headers say. */
export async function textOf(stream: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<string> {
  if (!stream) return '';
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      reader.cancel().catch(() => undefined);
      throw new TooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** The error of JSON.parse repeats a part of the text, so it does not go out of here. */
export function parsed(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

type Item = { reason?: unknown; message?: unknown; outcomeUnknown?: unknown; nothingSent?: unknown };

/** `message` is a text, or a list with texts and with objects that have a `reason`. */
function itemsOf(body: unknown): unknown[] {
  const { response, message } = (body ?? {}) as { response?: { message?: unknown } | null; message?: unknown };
  return [response?.message ?? message ?? []].flat();
}

function reasonsOf(items: unknown[]): string[] {
  return items
    .flatMap((item) => (typeof item === 'string' ? item : [(item as Item)?.reason, (item as Item)?.message]))
    .filter((text) => typeof text === 'string');
}

/**
 * The server was starting, and refused it before doing anything. A proxy can answer 503 too, and WhatsApp can fail with
 * another one: only this one has both the mark and the time to wait.
 */
export const wasNotReady = (error: YapYetiError) =>
  error instanceof YapYetiApiError &&
  error.status === 503 &&
  error.retryAfter !== undefined &&
  !error.outcomeUnknown &&
  itemsOf(error.body).some((item) => (item as Item)?.nothingSent === true);

const MAX_TEXT = 500;

/** The error for a status that is not 2xx. */
export function refusalOf(
  { status, statusText, headers }: Response,
  text: string,
  { route, reads }: { route: string; reads?: true },
  { clean, cleanAll }: { clean: (text: string) => string; cleanAll: (value: unknown) => unknown },
): YapYetiApiError {
  const json = parsed(text);
  const body = json ? cleanAll(json.value) : clean(text).slice(0, MAX_TEXT);
  const items = itemsOf(body);
  const reasons = reasonsOf(items);
  const says = (mark: 'outcomeUnknown' | 'nothingSent') => items.some((item) => (item as Item)?.[mark] === true);
  const retryAfter = headers.get('retry-after');

  return new YapYetiApiError(`${route} answered ${status}: ${reasons.join('. ') || clean(statusText) || 'no reason'}`, {
    status,
    reasons,
    body,
    retryAfter: retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
    // A proxy in the middle can fail after the server did it, and does not say it.
    outcomeUnknown: says('outcomeUnknown') || (!reads && status >= 500 && !says('nothingSent')),
  });
}
