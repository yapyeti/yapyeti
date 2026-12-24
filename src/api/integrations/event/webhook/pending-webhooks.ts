import { Logger } from '@config/logger.config';

const MB = 1024 * 1024;
/**
 * How long an event has, since it starts to be sent, before the next one of its chat stops waiting for it. A server that
 * is slow or down does not stop the chat, and lets one more go each time.
 */
const TURN_MS = 10_000;
/** What all the webhooks can keep at once, in times what one can. */
const INSTANCES_AT_LIMIT = 4;

const positive = (value: string | undefined, fallback: number) => (Number(value) > 0 ? Number(value) : fallback);
const maxEvents = () => positive(process.env.WEBHOOK_PENDING_MAX_EVENTS, 5000);
const maxBytes = () => positive(process.env.WEBHOOK_PENDING_MAX_MB, 128) * MB;

const MAX_LIDS = 20_000;
/** The phone that came with the LID of a chat: some events of the chat bring one, and some the other. */
const phones = new Map<string, string>();

/** The chat of an event, whatever the event is. */
export function chatOf(instanceName: string, data: any): string | undefined {
  const chat = data?.key?.remoteJid ?? data?.remoteJid ?? data?.id;
  if (typeof chat !== 'string' || !chat.includes('@')) return undefined;

  const both = [chat, data.key?.remoteJidAlt ?? data.remoteJidAlt];
  const lid = both.find((jid) => jid?.endsWith?.('@lid'));
  if (!lid) return chat;

  const id = `${instanceName} ${lid}`;
  const phone = both.find((jid) => jid?.endsWith?.('@s.whatsapp.net')) ?? phones.get(id);
  if (!phone) return chat;
  // The ones used last stay.
  phones.delete(id);
  phones.set(id, phone);
  if (phones.size > MAX_LIDS) phones.delete(phones.keys().next().value);
  return phone;
}

/** About what a value takes in memory. Turning it into text to measure it would take as much again. */
function sizeOf(value: unknown): number {
  let size = 0;
  const left = [value];
  while (left.length) {
    const next = left.pop();
    size += 16;
    if (typeof next === 'string') size += next.length;
    else if (ArrayBuffer.isView(next)) size += next.byteLength;
    else if (next && typeof next === 'object') for (const inner of Object.values(next)) left.push(inner);
  }
  return size;
}

/** Each webhook of an instance, its own and the global one, has its own limits. */
type Entry = { target: string; instanceName: string; chat: string; data: unknown };

/** An event on its way to a webhook. */
export class PendingWebhook {
  private readonly controller = new AbortController();
  public readonly signal = this.controller.signal;
  private isStarted = false;
  /** A request is on its way: between two attempts there is none. */
  public isSending = false;
  private start: () => void;
  private readonly started = new Promise<void>((resolve) => (this.start = resolve));
  private readonly dropped = new Promise<void>((resolve) =>
    this.signal.addEventListener('abort', () => resolve(), { once: true }),
  );

  constructor(
    public readonly bytes: number,
    private readonly previous: Promise<void> = Promise.resolve(),
  ) {}

  public drop() {
    this.controller.abort();
  }

  /** The value, unless the event is dropped before it comes. */
  public async orDropped<T>(value: Promise<T>): Promise<T> {
    await Promise.race([value, this.dropped]);
    this.signal.throwIfAborted();
    return value;
  }

  /** Waits for its turn in the chat. False if it was dropped meanwhile. */
  public async turn(): Promise<boolean> {
    await Promise.race([this.previous, this.dropped]);
    if (this.signal.aborted) return false;

    this.isStarted = true;
    this.start();
    return true;
  }

  /**
   * Ends when the next one of the chat can go. One that is never sent, because nobody asked for it or because it was
   * dropped, leaves the next one waiting for the same as itself.
   */
  public async next(done: Promise<void>): Promise<void> {
    await Promise.race([done, this.started]);
    if (!this.isStarted) return this.previous;

    let timer: NodeJS.Timeout;
    const enough = new Promise<void>((resolve) => (timer = setTimeout(resolve, TURN_MS)));
    await Promise.race([done, enough]);
    clearTimeout(timer);
  }
}

/** The oldest first. */
type Owner = { events: Set<PendingWebhook>; bytes: number };

/**
 * The events that were not delivered yet, with a limit: they are in memory, which all the instances share. Past it
 * the oldest ones are dropped, and the log says how many.
 */
class PendingWebhooks {
  private readonly logger = new Logger('PendingWebhooks');
  private readonly owners = new Map<string, Owner>();
  private readonly lastOfLine = new Map<string, Promise<void>>();
  private readonly droppedOf = new Map<string, number>();
  private bytes = 0;

  public async add(
    { target, instanceName, chat, data }: Entry,
    run: (pending: PendingWebhook) => Promise<void>,
  ): Promise<void> {
    const owner = `${target} webhook of "${instanceName}"`;
    const line = `${owner} ${chat}`;
    const own = this.owners.get(owner) ?? { events: new Set(), bytes: 0 };
    this.owners.set(owner, own);

    const pending = new PendingWebhook(sizeOf(data), this.lastOfLine.get(line));
    own.events.add(pending);
    own.bytes += pending.bytes;
    this.bytes += pending.bytes;
    this.keepLimits(owner);

    const done = run(pending).finally(() => this.remove(owner, pending));
    const next = pending.next(done).finally(() => {
      if (this.lastOfLine.get(line) === next) this.lastOfLine.delete(line);
    });
    this.lastOfLine.set(line, next);
    await done;
  }

  /** Waits for all of them to end, for this long at most, and logs how many are lost. */
  public async drain(maxMs: number): Promise<void> {
    const until = Date.now() + maxMs;
    while (this.owners.size && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    for (const [owner, { events }] of this.owners)
      this.logger.error(`${events.size} events of the ${owner} are lost: the API stops`);
  }

  private remove(owner: string, pending: PendingWebhook) {
    const own = this.owners.get(owner);
    if (!own?.events.delete(pending)) return;
    own.bytes -= pending.bytes;
    this.bytes -= pending.bytes;
    if (!own.events.size) this.owners.delete(owner);
  }

  private keepLimits(owner: string) {
    const own = this.owners.get(owner);
    while (own.events.size > maxEvents()) if (!this.dropOldest(owner)) break;
    while (own.bytes > maxBytes()) if (!this.dropOldest(owner)) break;

    while (this.bytes > maxBytes() * INSTANCES_AT_LIMIT) {
      // One with a single event has nothing to drop.
      const several = [...this.owners].filter(([, { events }]) => events.size > 1);
      if (!several.length) break;
      this.dropOldest(several.reduce((a, b) => (b[1].bytes > a[1].bytes ? b : a))[0]);
    }
  }

  /** The ones that wait go before the ones on their way, which are about to end. The newest always stays. */
  private dropOldest(owner: string): boolean {
    const older = [...this.owners.get(owner).events].slice(0, -1);
    const dropped = older.find(({ isSending }) => !isSending) ?? older[0];
    if (!dropped) return false;

    this.remove(owner, dropped);
    dropped.drop();
    this.noteDropped(owner);
    return true;
  }

  private noteDropped(owner: string) {
    const count = this.droppedOf.get(owner);
    this.droppedOf.set(owner, (count ?? 0) + 1);
    if (count) return;
    setTimeout(() => {
      this.logger.error(`${this.droppedOf.get(owner)} events dropped from the ${owner}: too many are pending`);
      this.droppedOf.delete(owner);
    }, 1000);
  }
}

export const pendingWebhooks = new PendingWebhooks();
