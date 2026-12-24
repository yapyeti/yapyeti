import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';

type RequestError = Error & {
  isAxiosError?: boolean;
  code?: string;
  config?: { method?: string; url?: string };
  response?: { status?: number };
};

// Prisma repeats the whole query in its message, with the text of the messages and the phone numbers.
const PRISMA_QUERY = /Invalid `[^`]*` invocation/;

function requestErrorReason({ name, code, message, config, response }: RequestError): string {
  const target = URL.canParse(config?.url ?? '') ? new URL(config.url).origin : undefined;
  const request = [config?.method?.toUpperCase(), target].filter(Boolean).join(' ');
  const reason = [name, code, response?.status].filter(Boolean).join(' ');
  return `${reason}: ${message}${request ? ` (${request})` : ''}`;
}

/** Its trace, without the other fields: the ones of the HTTP clients keep the request in them. */
function errorReason(error: RequestError & { status?: number; cause?: unknown }, parents: object[]): string {
  if (PRISMA_QUERY.test(error.message)) return shortErrorReason(error);

  const code = [error.code, error.status].filter(Boolean).join(' ');
  const cause = error.cause ? `\nCause: ${String(logValue(error.cause, parents))}` : '';
  return `${code ? `${code} ` : ''}${error.stack || `${error.name}: ${error.message}`}${cause}`;
}

function withoutQuery(text: string): string {
  const start = text.search(PRISMA_QUERY);
  return start < 0 ? text : `${text.slice(0, start)}${shortErrorReason({ message: text })}`;
}

/**
 * What the log keeps of a value. The error of a failed request carries the body that was sent, and one of the
 * database the whole query: both hold messages and keys, so only their reason is kept.
 */
export function logValue(value: unknown, parents: object[] = []): unknown {
  if (typeof value === 'string') return withoutQuery(value);
  if (!value || typeof value !== 'object') return value;
  if (parents.includes(value)) return '[Circular]';

  const inside = [...parents, value];
  if (Array.isArray(value)) return value.map((inner) => logValue(inner, inside));

  if ((value as RequestError).isAxiosError) return requestErrorReason(value as RequestError);
  if (value instanceof Error) return errorReason(value, inside);
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;

  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, logValue(inner, inside)]));
}
