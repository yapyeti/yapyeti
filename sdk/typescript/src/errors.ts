/** Everything that the client throws. No error has the key inside. */
export class YapYetiError extends Error {
  static {
    this.prototype.name = 'YapYetiError';
  }

  /**
   * It may have been done all the same: the message may have left, or the call may be ringing. Check it before you
   * repeat it. `false` is not a proof that it was not done: only that nothing says that it was.
   */
  readonly outcomeUnknown: boolean = false;
}

export type ApiErrorDetails = {
  status: number;
  reasons: string[];
  body: unknown;
  retryAfter: number | undefined;
  outcomeUnknown: boolean;
};

/** The server refused the request: its status is not 2xx. */
export class YapYetiApiError extends YapYetiError {
  static {
    this.prototype.name = 'YapYetiApiError';
  }

  /** The HTTP status. */
  readonly status: number;
  /** What the server says that happened. */
  readonly reasons: string[];
  /** The whole answer: an object, or the start of the text if it is not JSON. */
  readonly body: unknown;
  /** Seconds to wait before another try, if the server says it. */
  readonly retryAfter: number | undefined;
  override readonly outcomeUnknown: boolean;

  constructor(message: string, { status, reasons, body, retryAfter, outcomeUnknown }: ApiErrorDetails) {
    super(message);
    this.status = status;
    this.reasons = reasons;
    this.body = body;
    this.retryAfter = retryAfter;
    this.outcomeUnknown = outcomeUnknown;
  }
}

export type ConnectionFailure = 'timeout' | 'aborted' | 'network' | 'redirect' | 'not-json' | 'too-large';

/** There is no answer that can be used. */
export class YapYetiConnectionError extends YapYetiError {
  static {
    this.prototype.name = 'YapYetiConnectionError';
  }

  readonly reason: ConnectionFailure;
  /** The code of the system, such as `ECONNREFUSED`, if there is one. */
  readonly code: string | undefined;
  override readonly outcomeUnknown: boolean;

  constructor(message: string, reason: ConnectionFailure, outcomeUnknown: boolean, code?: string) {
    super(message);
    this.reason = reason;
    this.outcomeUnknown = outcomeUnknown;
    this.code = code;
  }
}

/** What arrived is not an event of your server. Answer with `status`. */
export class YapYetiWebhookError extends YapYetiError {
  static {
    this.prototype.name = 'YapYetiWebhookError';
  }

  readonly status: 400 | 401 | 422;

  constructor(message: string, status: 400 | 401 | 422) {
    super(message);
    this.status = status;
  }
}
