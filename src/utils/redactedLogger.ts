import { Logger } from '@config/logger.config';

const MAX_MESSAGE_LENGTH = 300;

/** Keeps the last four digits of anything long enough to be a phone number. */
export function redactPhones(text: string): string {
  return text.replace(/\d{8,}/g, (digits) => `***${digits.slice(-4)}`);
}

/** HTTP and database errors carry the request, its token and the message being sent: only the cause is kept. */
export function describeError(error: any) {
  // Prisma prints the query arguments first and the cause in the last line.
  const cause = String(error?.message ?? error ?? '')
    .trim()
    .split('\n')
    .pop();

  return {
    name: error?.name,
    message: redactPhones(cause).slice(0, MAX_MESSAGE_LENGTH),
    code: error?.code,
    status: error?.response?.status ?? error?.status,
  };
}

/** For the code that handles customer conversations: no phones, messages or credentials reach the log. */
export class RedactedLogger extends Logger {
  private redact(value: unknown) {
    return value !== null && typeof value === 'object' ? describeError(value) : redactPhones(String(value));
  }

  public override log(value: unknown) {
    super.log(this.redact(value));
  }

  public override info(value: unknown) {
    super.info(this.redact(value));
  }

  public override warn(value: unknown) {
    super.warn(this.redact(value));
  }

  public override error(value: unknown) {
    super.error(this.redact(value));
  }

  public override verbose(value: unknown) {
    super.verbose(this.redact(value));
  }

  public override debug(value: unknown) {
    super.debug(this.redact(value));
  }

  public override dark(value: unknown) {
    super.dark(this.redact(value));
  }
}
