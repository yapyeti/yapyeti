import { CallRefusedError, TransferTarget } from './call-limits';
import { TransferFailure } from './connector-protocol';

/** How long the connector has to say that it is dialling. One that does not know `dial` says nothing. */
export const DIAL_REPLY_MS = 5_000;
/** How long the phone may ring. */
export const RING_SECONDS = 30;
/** How long the connector has, once it is dialling, to say how it went. */
export const DIAL_RESULT_MS = 40_000;
/** How long a person who has picked up has to be heard. */
export const CONNECT_MS = 10_000;

export type TransferStatus = 'accepted' | 'in_progress' | 'completed' | 'failed';

export interface TransferRequested {
  transferId: string;
  by: 'connector' | 'api';
  target: TransferTarget;
}

export interface TransferView extends TransferRequested {
  status: TransferStatus;
  /** Why it failed. */
  reason?: TransferFailure;
  /** The call to whoever takes it, when it is placed here. */
  legCallId?: string;
}

const STATUS_TEXT = { 400: 'Bad Request', 409: 'Conflict', 503: 'Service Unavailable' };

/** The transfer cannot even start. The message begins with the reason that the connector gets. */
export class TransferRefusedError extends Error {
  readonly error: string;

  constructor(
    readonly status: keyof typeof STATUS_TEXT,
    readonly reason: TransferFailure,
    why: string,
  ) {
    super(`${reason}: ${why}`);
    this.error = STATUS_TEXT[status];
  }
}

/** Why the call to whoever had to take it ended before they were on it. */
export function legFailure(end?: { by: string; reason?: string }): TransferFailure {
  if (end?.by !== 'peer') return 'unavailable';
  return end.reason === 'declined' || end.reason === 'busy' ? end.reason : 'no_answer';
}

/** What a connector is told about an error. */
export function transferFailure(error: unknown): TransferFailure {
  if (error instanceof TransferRefusedError) return error.reason;
  const forbidden =
    error instanceof CallRefusedError && (error.status === 403 || error.limit === 'maxTransfersPerCall');
  return forbidden ? 'not_allowed' : 'unavailable';
}

/**
 * A call being handed over to somebody else. It exists from the moment it is asked for, before anything is checked,
 * so two requests at once cannot both go on, and it ends only once: whatever comes later changes nothing.
 */
export class CallTransfer<Leg = unknown> {
  readonly view: TransferView;
  /** Whoever asked for it knows that it is going on. */
  accepted = false;
  /** The call to whoever takes it. It belongs to this transfer and not to the call: the next one has its own. */
  leg?: Leg;
  private over = false;
  private timer?: NodeJS.Timeout;

  constructor(
    request: TransferRequested,
    private readonly report: () => void,
    private readonly expired: (reason: TransferFailure) => void,
  ) {
    this.view = { ...request, status: 'accepted' };
  }

  get pending(): boolean {
    return !this.over;
  }

  get completed(): boolean {
    return this.view.status === 'completed';
  }

  /** Goes on to `status` and tells everybody. Returns false if it was already over. */
  move(status: TransferStatus, reason?: TransferFailure): boolean {
    if (this.over) return false;
    clearTimeout(this.timer);
    if (status === 'accepted') this.accepted = true;
    this.over = status === 'completed' || status === 'failed';
    this.view.status = status;
    if (reason) this.view.reason = reason;
    this.report();
    return true;
  }

  /** Gives up with `reason` unless it moves on, or is given another term, in `ms`. */
  within(ms: number, reason: TransferFailure): void {
    clearTimeout(this.timer);
    if (this.pending) this.timer = setTimeout(() => this.expired(reason), ms);
  }
}
