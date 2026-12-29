import { createJid } from '@utils/createJid';

/** Where a call can be transferred to. A type and not an interface, so it can be saved as JSON. */
export type TransferTarget = { type: 'whatsapp' | 'phone'; number: string };

/** What an instance may do with calls. Closed until somebody opens it on purpose. */
export interface CallLimits {
  /** Who can be called: a full number (`15550100000`), a prefix (`1555*`) or anyone (`*`). Empty is nobody. */
  allowedDestinations: string[];
  /** Calls at the same time, placed and answered. */
  maxConcurrentCalls: number;
  /** Calls placed in the last 24 hours. */
  maxCallsPerDay: number;
  /** Calls answered in the last 24 hours. Apart from the others, so callers cannot use up the calls to be placed. */
  maxAnswersPerDay: number;
  /** Of those, the ones answered to the same person. */
  maxAnswersPerCaller: number;
  /** Longest call. VOIP_MAX_CALL_SECONDS is the ceiling. */
  maxCallSeconds: number;
  /** Who a call can be transferred to: only full numbers. Apart from `allowedDestinations`. Empty is nobody. */
  transferDestinations: TransferTarget[];
  /** Transfers in the last 24 hours. They count neither as placed nor as answered. */
  maxTransfersPerDay: number;
  /** Of those, the ones of calls with the same person. */
  maxTransfersPerCaller: number;
  /** Whether the key of the instance can change `allowedDestinations` and `maxConcurrentCalls`, and nothing else. */
  instanceCanChange: boolean;
  /** The most that it can set `maxConcurrentCalls` to. */
  instanceMaxConcurrentCalls: number;
}

/** Kept apart from the limits: the version before refuses the limits with a field that it does not know. */
export type LimitsPermission = Pick<CallLimits, 'instanceCanChange' | 'instanceMaxConcurrentCalls'>;

/** What the key of an instance can ask for, if it may. */
export interface LimitsChange {
  add?: string[];
  remove?: string[];
  maxConcurrentCalls?: number;
}

/** Transfers that can be asked for in one call, also those that are refused. */
export const MAX_TRANSFERS_PER_CALL = 2;

export const DEFAULT_LIMITS: CallLimits = {
  allowedDestinations: [],
  maxConcurrentCalls: 1,
  maxCallsPerDay: 50,
  maxAnswersPerDay: 50,
  maxAnswersPerCaller: 10,
  maxCallSeconds: 3_600,
  transferDestinations: [],
  maxTransfersPerDay: 20,
  maxTransfersPerCaller: 3,
  instanceCanChange: false,
  instanceMaxConcurrentCalls: 1,
};

const DAY_MS = 24 * 3_600_000;

/** A limit that the call would break. The message starts with the name of the limit. */
export class CallRefusedError extends Error {
  readonly status: number;
  readonly error: string;
  readonly retryAfter?: number;

  constructor(
    readonly limit: Exclude<keyof CallLimits, 'maxCallSeconds'> | 'maxTotalCalls' | 'maxTransfersPerCall',
    why: string,
    waitMs?: number,
  ) {
    super(`${limit}: ${why}`);
    const forbidden = limit === 'allowedDestinations' || limit === 'transferDestinations';
    this.status = forbidden ? 403 : 429;
    this.error = forbidden ? 'Forbidden' : 'Too Many Requests';
    if (waitMs !== undefined) this.retryAfter = Math.max(1, Math.ceil(waitMs / 1_000));
  }
}

/** `number` has digits only, as in a WhatsApp jid. */
export function isAllowedDestination(number: string, allowed: string[]): boolean {
  return allowed.some((entry) => {
    if (entry.endsWith('*')) return number.startsWith(entry.slice(0, -1));
    // Some countries have numbers that WhatsApp writes in another way, and the jid of the call has that one.
    return entry === number || createJid(entry) === `${number}@s.whatsapp.net`;
  });
}

/** For the log, which has no numbers: at most a third of its digits, and never more than four. */
export function hiddenEntry(entry: string): string {
  const digits = entry.replace('*', '');
  const shown = Math.min(4, Math.floor(digits.length / 3));
  return entry.endsWith('*') ? `${digits.slice(0, shown)}${digits && '…'}*` : `…${digits.slice(-shown)}`;
}

/** What changed from one to the other, without the numbers. Nothing if they are the same. */
export function limitsChanged(before: CallLimits, now: CallLimits): string[] {
  const added = now.allowedDestinations.filter((entry) => !before.allowedDestinations.includes(entry));
  const removed = before.allowedDestinations.filter((entry) => !now.allowedDestinations.includes(entry));
  const list = (name: string, entries: string[]) => {
    const more = entries.length > 10 ? `, and ${entries.length - 10} more` : '';
    return entries.length
      ? [`allowedDestinations ${name} ${entries.slice(0, 10).map(hiddenEntry).join(', ')}${more}`]
      : [];
  };
  const others = (Object.keys(DEFAULT_LIMITS) as (keyof CallLimits)[])
    .filter((name) => name !== 'allowedDestinations')
    .filter((name) => JSON.stringify(before[name]) !== JSON.stringify(now[name]))
    // Who a call can be transferred to are numbers too.
    .map((name) => (name === 'transferDestinations' ? name : `${name} from ${before[name]} to ${now[name]}`));
  return [...list('with', added), ...list('without', removed), ...others];
}

/** Whether both are the same number. WhatsApp writes those of some countries in two ways; a phone is dialled as it is. */
export function isSameNumber(type: TransferTarget['type'], one: string, other: string): boolean {
  return one === other || (type === 'whatsapp' && createJid(one) === createJid(other));
}

/** The type has to match too: `*` and prefixes mean nothing here. */
export function isAllowedTransfer({ type, number }: TransferTarget, allowed: TransferTarget[]): boolean {
  return allowed.some((entry) => entry.type === type && isSameNumber(type, entry.number, number));
}

/** Calls in progress on the whole server. */
export class CallSlots {
  private used = 0;

  /** Takes a slot and returns how to give it back, or nothing when they are all taken. */
  take(max: number): (() => void) | undefined {
    if (this.used >= max) return undefined;
    this.used++;
    let held = true;
    return () => {
      if (held) this.used--;
      held = false;
    };
  }
}

export const serverCallSlots = new CallSlots();

/** The place of a call in the limits. */
export interface Reservation {
  release(): void;
  /** The call was neither placed nor answered: it does not count for the day either. */
  refund(): void;
}

/** Hashes that tell callers apart. A person can have two: of the number and of the address that hides it. */
export interface Caller {
  id: string;
  also?: string;
}

/**
 * A call of the last 24 hours. `caller`, and `also` if it is known, are there when it was answered. A transfer is
 * neither placed nor answered, and has those of the person that was transferred.
 */
export interface CountedCall {
  time: number;
  caller?: string;
  also?: string;
  transfer?: true;
}

/** Those of the same person, also under the other address if WhatsApp has shown that both are the same. */
export function ofCaller<T>(list: T[], { id, also }: Caller, idsOf: (item: T) => string[]): T[] {
  const known = new Set([id, also].filter(Boolean));
  const same = (item: T) => idsOf(item).some((other) => known.has(other));
  for (const item of list.filter(same)) for (const other of idsOf(item)) if (other) known.add(other);
  return list.filter(same);
}

/** Counts the calls of one instance, in progress and in the last 24 hours. */
export class CallQuota {
  private inProgress = 0;
  private calls: CountedCall[] = [];

  constructor(
    private readonly maxTotalCalls: number,
    private readonly slots: CallSlots,
  ) {}

  /** The calls of the last 24 hours, oldest first. */
  get lastDay(): CountedCall[] {
    const now = Date.now();
    this.calls = this.calls.filter(({ time }) => now - time < DAY_MS);
    return [...this.calls];
  }

  /** How many of each kind there were in the last 24 hours. */
  get counts(): { placed: number; answered: number; transferred: number } {
    const calls = this.lastDay;
    const own = calls.filter(({ transfer }) => !transfer);
    const answered = own.filter(({ caller }) => caller).length;
    return { placed: own.length - answered, answered, transferred: calls.length - own.length };
  }

  restore(calls: CountedCall[]): void {
    this.calls = [...calls, ...this.calls];
  }

  /**
   * Checks and takes a place in one step, so calls that come together cannot share the last one. `caller` says who is
   * being answered; without it the call is placed.
   */
  reserve(limits: CallLimits, caller?: Caller): Reservation {
    if (this.inProgress >= limits.maxConcurrentCalls) {
      throw new CallRefusedError('maxConcurrentCalls', `calls in progress on this instance: ${this.inProgress}`);
    }
    const calls = this.lastDay.filter((call) => !call.transfer);
    if (caller) {
      const answered = calls.filter((call) => call.caller);
      this.checkDay('maxAnswersPerDay', limits.maxAnswersPerDay, answered);
      this.checkDay('maxAnswersPerCaller', limits.maxAnswersPerCaller, this.sameCaller(answered, caller));
    } else {
      const placed = calls.filter((call) => !call.caller);
      this.checkDay('maxCallsPerDay', limits.maxCallsPerDay, placed);
    }
    const releaseSlot = this.takeSlot();
    this.inProgress++;
    return this.count(caller, () => {
      this.inProgress--;
      releaseSlot();
    });
  }

  /**
   * The same for transferring the call of `caller`. It does not count as a call in progress of the instance, or with
   * one at a time nothing could be transferred, but the new call takes room in the server. A phone is dialled by the
   * connector (`callsHere` false), and takes none.
   */
  reserveTransfer(limits: CallLimits, caller: Caller, callsHere: boolean): Reservation {
    const transfers = this.lastDay.filter((call) => call.transfer);
    this.checkDay('maxTransfersPerDay', limits.maxTransfersPerDay, transfers);
    this.checkDay('maxTransfersPerCaller', limits.maxTransfersPerCaller, this.sameCaller(transfers, caller));
    return this.count(caller, callsHere ? this.takeSlot() : () => undefined, true);
  }

  private sameCaller(calls: CountedCall[], caller: Caller): CountedCall[] {
    return ofCaller(calls, caller, (call) => [call.caller, call.also]);
  }

  private takeSlot(): () => void {
    const release = this.slots.take(this.maxTotalCalls);
    if (!release) throw new CallRefusedError('maxTotalCalls', 'the server has no room for more calls');
    return release;
  }

  private count(caller: Caller | undefined, release: () => void, transfer = false): Reservation {
    const call: CountedCall = {
      time: Date.now(),
      ...(caller && { caller: caller.id, ...(caller.also && { also: caller.also }) }),
      ...(transfer && { transfer: true as const }),
    };
    this.calls.push(call);
    let held = true;
    return {
      release: () => {
        if (!held) return;
        held = false;
        release();
      },
      refund: () => {
        this.calls = this.calls.filter((other) => other !== call);
      },
    };
  }

  private checkDay(limit: CallRefusedError['limit'], max: number, calls: CountedCall[]) {
    if (calls.length < max) return;
    const freed = calls[calls.length - max]?.time;
    const waitMs = freed === undefined ? undefined : freed + DAY_MS - Date.now();
    throw new CallRefusedError(limit, `calls in the last 24 hours: ${calls.length}`, waitMs);
  }
}
