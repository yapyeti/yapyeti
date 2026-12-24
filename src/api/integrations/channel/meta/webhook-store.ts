/** Answered as 503, so that whoever sent the webhook sends it again. */
export class WebhookNotStoredError extends Error {
  readonly status = 503;
  readonly error = 'Service Unavailable';

  constructor(cause: unknown) {
    super('The webhook could not be stored, send it again', { cause });
    this.name = 'WebhookNotStoredError';
  }
}

// Value too long, repeated, out of range or not valid, or without the row it belongs to.
const DATA_ERRORS = /^P20(00|02|03|05|06|07|11|12|13|20|23|33)$/;

/** The database will refuse the same data every time: asking for it again would never end. */
function isRefusedData(error: any): boolean {
  if (error?.name === 'PrismaClientValidationError' || DATA_ERRORS.test(error?.code)) return true;
  // Those that Prisma does not name keep the SQLSTATE, in `state` with MySQL: 22 is invalid data and 23 a constraint.
  const cause = error?.meta?.driverAdapterError?.cause;
  if (/^2[23][0-9A-Z]{3}$/.test(cause?.state ?? cause?.originalCode)) return true;
  // Text that its column cannot keep: MySQL gives it no SQLSTATE of its own.
  return String(cause?.originalCode) === '1366';
}

/** Runs a query that a webhook needs. If the database cannot answer now, the sender is asked to try again. */
export async function storing<T>(query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    throw isRefusedData(error) ? error : new WebhookNotStoredError(error);
  }
}

const inProgress = new Map<string, Promise<void>>();

/** The same message can come twice at once: the second waits for the first and ends as it does. */
export function onlyOnce(id: string, store: () => Promise<void>): Promise<void> {
  const current = inProgress.get(id);
  if (current) return current;

  const started = store().finally(() => inProgress.delete(id));
  inProgress.set(id, started);
  return started;
}

export type Task = () => Promise<void>;

/** What is done with a message once it is stored: at once, or when the sender has its answer. */
export type Later = (task: Task) => unknown;
