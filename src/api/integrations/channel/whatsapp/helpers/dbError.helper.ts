/** Prisma codes for a database that cannot be reached or closed the connection. */
const DOWN_CODES = new Set(['P1001', 'P1002', 'P1017', '57P01', '57P02', '57P03', 'ECONNRESET', 'ECONNREFUSED']);
/**
 * Prisma codes for a query that ran out of time (P1008) or of pool connections (P2024). On a big batch they may
 * come from the batch itself, not from the database being down.
 */
const BUSY_CODES = new Set(['P1008', 'P2024']);

/** Individual failures logged per history batch; past this only the total is logged. */
export const HISTORY_FAILURES_LOGGED = 5;
/** Failed saves in a row before prefiltering rows missing the required message type. */
export const HISTORY_MAX_FAILURES_IN_A_ROW = 20;

/** What is read of the last line of an error to mask it. More than what is kept, because masking makes it shorter. */
const MAX_MASKED = 10_000;

/** What the driver adapter reports inside a failed raw query, which always carries the code P2010. */
const DOWN_KINDS = new Set(['ConnectionClosed', 'DatabaseNotReachable', 'SocketTimeout']);
/** The MySQL driver reports its own numbers: closed socket, timeouts and a pool without connections. */
const DOWN_MYSQL_ERRORS = new Set([45001, 45009, 45012, 45013, 45026, 45027, 45028, 45035, 45037, 45039, 45042, 45061]);
/** The Postgres driver gives no code when the connection closes while a query is running. */
const CLOSED_CONNECTION =
  /^(Connection terminated|Client has encountered a connection error|Client was closed|terminating connection due to administrator)/;

type DatabaseError = {
  name?: string;
  code?: string;
  message?: string;
  cause?: { originalCode?: string; code?: number };
  meta?: { driverAdapterError?: { cause?: { kind?: string; originalCode?: string; code?: number } } };
};

/** True when the database is down or unreachable, whatever the query was. */
export function isDatabaseDown(error: unknown): boolean {
  const e = error as DatabaseError | undefined;
  const driverCause = e?.meta?.driverAdapterError?.cause;
  return (
    e?.name === 'PrismaClientInitializationError' ||
    e?.name === 'PrismaClientRustPanicError' ||
    DOWN_CODES.has(e?.cause?.originalCode ?? '') ||
    DOWN_CODES.has(driverCause?.originalCode ?? '') ||
    DOWN_KINDS.has(driverCause?.kind ?? '') ||
    DOWN_MYSQL_ERRORS.has(e?.cause?.code) ||
    DOWN_MYSQL_ERRORS.has(driverCause?.code) ||
    CLOSED_CONNECTION.test(e?.message ?? '') ||
    DOWN_CODES.has(e?.code ?? '')
  );
}

/**
 * True when the database cannot take even one more row: down, or out of time or connections on a single-row
 * query. Not for a whole batch: see `isDatabaseDown`.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  return isDatabaseDown(error) || BUSY_CODES.has((error as { code?: string } | undefined)?.code ?? '');
}

/**
 * The reason of an error, short and without data. Prisma repeats the whole query in its message, with message
 * text and phone numbers, so only the error's name and code and the last line of its message are kept, with
 * addresses and long digit runs masked.
 */
export function shortErrorReason(error: unknown): string {
  const e = error as { name?: string; code?: string; message?: string } | undefined;
  const text = String(e?.message ?? error ?? '').trimEnd();
  const line = text.slice(text.lastIndexOf('\n') + 1).trimStart();
  // Of a long line only the start is looked at, and word by word: the thread that does it is the one of every instance.
  // The word that the limit cuts is left out, because half an address or half a number would not be masked.
  const start = line.length > MAX_MASKED ? line.slice(0, MAX_MASKED).replace(/(?<!\S)\S+$/, '…') : line;
  const reason = start
    .replace(/\S+/g, (word) => (/.@./.test(word) ? '<jid>' : word))
    .replace(/\d{6,}/g, '<number>')
    .slice(0, 160);
  const kind = [e?.name, e?.code].filter(Boolean).join(' ') || 'Error';
  return reason ? `${kind}: ${reason}` : kind;
}
