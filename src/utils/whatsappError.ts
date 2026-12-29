import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';

export type WhatsAppFailure = {
  /** Code WhatsApp (or the socket) gave, or null when there was none. */
  code: number | null;
  reason: string;
  /** The answer never arrived: the operation may have been applied, so check before repeating it. */
  outcomeUnknown?: true;
  /** What to do, when the operation knows what the code means for it. */
  advice?: string;
};

const TIMED_OUT = 408;
const CONNECTION_CLOSED = 428;
const NETWORK_ERRORS = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT']);

/**
 * Reads the code and reason of an error thrown by Baileys. A rejected query carries the WhatsApp code in
 * `data` (its statusCode stays 500) and a GraphQL one inside it; metadata and socket errors use `output.statusCode`.
 */
export function whatsappFailure(error: any): WhatsAppFailure {
  // A query in flight when the socket drops is rejected with the bare close code (1006) or the network error.
  if (typeof error === 'number' || NETWORK_ERRORS.has(error?.code)) {
    return { code: CONNECTION_CLOSED, reason: 'Connection Closed', outcomeUnknown: true };
  }
  // Not from Baileys: a database error, for one, repeats the query with phone numbers in its message.
  if (!error?.isBoom) return { code: null, reason: shortErrorReason(error) };

  const reason = error.message;
  const whatsappCode = error.data?.extensions?.error_code ?? error.data;
  if (typeof whatsappCode === 'number' && Number.isFinite(whatsappCode)) return { code: whatsappCode, reason };

  const statusCode = error.output.statusCode;
  if (statusCode === TIMED_OUT || statusCode === CONNECTION_CLOSED) {
    return { code: statusCode, reason, outcomeUnknown: true };
  }
  return { code: typeof statusCode === 'number' && statusCode !== 500 ? statusCode : null, reason };
}

/** Catalogs are read over HTTPS, so a network error there says nothing about the connection with WhatsApp. */
export function catalogFailure(error: any): WhatsAppFailure {
  const networkCode = error?.isBoom ? undefined : (error?.cause?.code ?? error?.code);
  if (typeof networkCode === 'string') {
    return { code: null, reason: `The catalog server could not be reached (${networkCode})` };
  }
  const failure = whatsappFailure(error);
  const graphqlCode = error?.data?.errors?.[0]?.code;
  return typeof graphqlCode === 'number' ? { ...failure, code: graphqlCode } : failure;
}

// WhatsApp codes are not HTTP statuses of this API: a WhatsApp 401 must not look like a wrong apikey.
function httpStatus(error: any, { code, outcomeUnknown }: WhatsAppFailure): number {
  if (outcomeUnknown) return code === TIMED_OUT ? 504 : 503;
  if (code === 404 || code === 429) return code;
  if (code !== null && code >= 400 && code < 500) return 400;
  return error?.isBoom ? 502 : 500;
}

/** For what fails before a change is sent: whatever happened, nothing was applied. */
export function throwBeforeChange(action: string, error: any): never {
  const failure = whatsappFailure(error);
  const status = httpStatus(error, failure);
  delete failure.outcomeUnknown;
  throw { status, error: 'WhatsApp Error', message: [action, { ...failure, nothingSent: true }] };
}

/**
 * Ends the request with the real WhatsApp reason, plus any `details` the caller needs to recover. Exceptions
 * this API already built pass through unchanged. The advice goes with the reason: programs count on what `message` lists.
 */
export function throwWhatsAppError(
  action: string,
  error: any,
  details?: Record<string, unknown>,
  adviceFor?: (failure: WhatsAppFailure) => string | undefined,
): never {
  if (typeof error?.status === 'number' && error?.error) throw error;

  const failure = whatsappFailure(error);
  const advice = adviceFor?.(failure);
  if (advice) failure.advice = advice;
  throw {
    status: httpStatus(error, failure),
    error: 'WhatsApp Error',
    message: [action, failure, ...(details ? [details] : [])],
  };
}
