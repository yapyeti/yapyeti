import type { PrismaRepository } from '@api/repository/repository.service';
import { BadRequestException, InternalServerErrorException, NotFoundException } from '@exceptions';
import type { Prisma, VoipCall as StoredCall } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { basename } from 'path';

import { shortErrorReason } from '../helpers/dbError.helper';
import type { RecordingStore } from './recording-store';
import type { VoipCallView } from './voip.service';
import { pcmDurationMs } from './wav';

const DAY_MS = 24 * 3_600_000;
/** Between the tries to save a call. The last one is repeated for as long as the process lives. */
const RETRIES_MS = [1_000, 5_000, 30_000, 120_000];
/** A database that does not answer does not fail either: after this, the others go on without that write. */
const ANSWER_MS = 10_000;
/** Writes at the same time in the whole server, whose connections are ten by default and also for the messages. */
const WRITES = 4;
/** More, while some have no answer: a lock on one call does not stop the rest. */
const EXTRA_WRITES = 2;
/** Of one instance, so that the others always have a place, also when the server stops. */
const OWN_WRITES = 3;
/** Of each instance. */
const MAX_UNSAVED = 1_000;
/** The code of the database for a call whose instance was deleted. */
const NO_INSTANCE = 'P2003';
const DEFAULT_PAGE = 50;
/** How far the time of a notice can be from the call it is about: what a phone rings, and clocks that differ. */
export const NOTICE_MARGIN_MS = 120_000;
/** More than any call takes, to look for the one of a notice only among the recent ones. */
const LONGEST_CALL_MS = 3 * 3_600_000;
/** Old calls are deleted a few at a time: MySQL lets nobody save a call meanwhile. */
const DELETE_BATCH = 1_000;
const DELETE_PAUSE_MS = 100;

/** All that is kept of a call. `id` is its own: whoever calls chooses the `callId`, and can repeat it. */
export type CallRecord = Omit<StoredCall, 'instanceId' | 'transfer'> & { transfer: VoipCallView['transfer'] | null };

export interface HistoryQuery {
  direction?: 'incoming' | 'outgoing';
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
}

/** What WhatsApp says of a call that was missed or taken elsewhere. `timestamp` is in seconds. */
export interface CallNotice {
  /** Nothing if it is not one that can be a file name. */
  callId: string | null;
  status: VoipCallView['status'];
  endReason: VoipCallView['endReason'];
  from?: string;
  timestamp?: number;
}

/** Shares the writes between the instances. */
export class HistoryWrites {
  private active = 0;
  private late = 0;
  private readonly waiting = new Set<() => void>();

  private get isFull(): boolean {
    return this.active >= WRITES + Math.min(this.late, EXTRA_WRITES);
  }

  /** Without a place, `whenFree` is called once there can be one. */
  take(whenFree: () => void): boolean {
    if (this.isFull) {
      this.waiting.add(whenFree);
      return false;
    }
    this.active++;
    return true;
  }

  noAnswer() {
    this.late++;
    this.wake();
  }

  release(wasLate: boolean) {
    this.active--;
    if (wasLate) this.late--;
    this.wake();
  }

  /** The one that waits the longest goes first, and to the end of the line if it wants more. */
  private wake() {
    for (const whenFree of [...this.waiting]) {
      if (this.isFull) return;
      this.waiting.delete(whenFree);
      whenFree();
    }
  }
}

const serverWrites = new HistoryWrites();

interface CallHistoryOptions {
  /** Without it nothing is kept. */
  db?: Pick<PrismaRepository, 'voipCall'>;
  instanceId: () => string;
  ownNumber?: () => string | undefined;
  confirmedNumber?: (from: string) => Promise<string | undefined>;
  recordings: RecordingStore;
  /** The calls in progress. */
  live: () => CallRecord[];
  /** Whether the file of the recording of a call is still open. */
  isRecording: (id: string) => boolean;
  /** The ones of the server by default. */
  writes?: HistoryWrites;
  logger: { warn(value: unknown): void; error(value: unknown): void };
}

interface Unsaved {
  record: CallRecord;
  /** What it says can be about a call that is known. `end` is only that: without its call it is nothing. */
  notice?: 'call' | 'end';
  tries: number;
  timer?: NodeJS.Timeout;
}

/** Some texts come from whoever calls. One that the database refuses would hide the call. */
const clip = (text: string | undefined, length: number): string | null =>
  text ? text.replace(/\0/g, '').slice(0, length) : null;
const dateOf = (iso: string | undefined): Date | null => (iso ? new Date(iso) : null);
const digitsOf = (jid: string | null) => /^([0-9]{1,20})(?::[0-9]+)?@s\.whatsapp\.net$/.exec(jid ?? '')?.[1];

type Described = 'direction' | 'peer' | 'status' | 'createdAt' | 'activeAt' | 'endedAt' | 'endReason' | 'error';

/** What is kept of a call as it is now. */
export function recordOf(
  view: Pick<VoipCallView, Described | 'transfer'> & { callId: string | null },
  own: { id: string; recordingFile?: string; transferOfId?: string },
): CallRecord {
  const { transfer } = view;
  return {
    id: own.id,
    callId: view.callId,
    direction: view.direction,
    peer: clip(view.peer, 100),
    peerNumber: null,
    ownNumber: null,
    status: view.status,
    createdAt: new Date(view.createdAt),
    activeAt: dateOf(view.activeAt),
    endedAt: dateOf(view.endedAt),
    endedBy: clip(view.endReason?.by, 20),
    endReason: clip(view.endReason?.reason, 100),
    error: clip(view.error, 255),
    recordingFile: own.recordingFile ? basename(own.recordingFile) : null,
    transfer: transfer ? { ...transfer, target: { ...transfer.target } } : null,
    transferOfId: own.transferOfId ?? null,
  };
}

/** False only if they are surely two people: one can be named by the number and by the private address. */
export function isSamePerson(one: string | null | undefined, other: string | null | undefined): boolean {
  if (!one || !other) return true;
  const [[user, server], [otherUser, otherServer]] = [one, other].map((jid) => jid.replace(/:[0-9]+@/, '@').split('@'));
  return server !== otherServer || user === otherUser;
}

/** Nobody answered it, and it was cut by a stop of the server or of its connection: how it ended is still to be known. */
const isUnfinished = ({ activeAt, endedAt, endedBy, endReason }: StoredCall): boolean =>
  !activeAt && (!endedAt || (endedBy !== 'peer' && /disconnected$/.test(endReason ?? '')));

/**
 * The calls of an instance, in the database. Nothing here holds a call: each one is saved behind it, whole every time,
 * so a state that could not be saved is made up for by the next one.
 */
export class CallHistory {
  /** The last state of the calls that are not in the database yet, the oldest first. */
  private readonly unsaved = new Map<string, Unsaved>();
  /** The calls being written. Each one only once at a time, so an older state never replaces a newer one. */
  private readonly saving = new Set<string>();
  private readonly writes: HistoryWrites;
  private whenSaved: (() => void)[] = [];

  constructor(private readonly options: CallHistoryOptions) {
    this.writes = options.writes ?? serverWrites;
  }

  /** Calls that would be lost if the process ended now. */
  get pending(): number {
    return [...this.unsaved.values()].filter(({ notice }) => notice !== 'end').length;
  }

  save(record: CallRecord, notice?: Unsaved['notice']): void {
    if (!this.options.db) return;
    clearTimeout(this.unsaved.get(record.id)?.timer);
    const ownNumber = clip(this.options.ownNumber?.(), 20);
    this.unsaved.set(record.id, { record: { ...record, ownNumber }, notice, tries: 0 });
    if (this.unsaved.size > MAX_UNSAVED) this.forgetOldest();
    this.writeNext();
  }

  /** Tries again now what was waiting. Resolves when everything is saved. */
  flush(): Promise<void> {
    for (const entry of this.unsaved.values()) {
      clearTimeout(entry.timer);
      Object.assign(entry, { timer: undefined, tries: 0 });
    }
    this.writeNext();
    return new Promise((resolve) => (this.unsaved.size ? this.whenSaved.push(resolve) : resolve()));
  }

  private forgetOldest() {
    // One that is being written can still be saved. The end of a call that may not be known goes before any call.
    const idle = [...this.unsaved].filter(([one]) => !this.saving.has(one));
    const [id, { timer, notice }] = idle.find(([, entry]) => entry.notice === 'end') ?? idle[0];
    clearTimeout(timer);
    this.unsaved.delete(id);
    if (notice === 'end') return;
    this.options.logger.error(`VoIP: ${MAX_UNSAVED} calls wait for the database: how the oldest one ended is lost`);
  }

  /** Saves what WhatsApp says of a call that is not in progress here, unless it is known already. */
  saveNotice({ callId, status, endReason, from, timestamp }: CallNotice, notice: Unsaved['notice'] = 'call'): void {
    const at = new Date(timestamp > 0 ? Math.min(timestamp * 1000, Date.now()) : Date.now()).toISOString();
    const id = timestamp > 0 && notice === 'call' ? this.noticeId(callId, from, timestamp) : randomUUID();
    const view = { callId, direction: 'incoming', peer: from, status, createdAt: at, endedAt: at, endReason } as const;
    this.save(recordOf(view, { id }), notice);
  }

  /** The same for the same notice, which can come twice. */
  private noticeId(...notice: unknown[]): string {
    const text = JSON.stringify([this.options.instanceId(), ...notice]);
    const hash = createHash('sha256').update(text).digest('hex');
    return hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
  }

  private readonly writeNext = () => {
    for (const [id, entry] of this.unsaved) {
      if (entry.timer || this.saving.has(id) || (entry.notice && this.isCallUnsaved(entry.record.callId))) continue;
      if (this.saving.size >= OWN_WRITES || !this.writes.take(this.writeNext)) return;
      this.saving.add(id);
      void this.write(id, entry);
    }
  };

  /** A notice waits for the call that it can be about. */
  private isCallUnsaved(callId: string | null): boolean {
    return [...this.unsaved.values()].some(({ record, notice }) => !notice && record.callId === callId);
  }

  private async write(id: string, entry: Unsaved): Promise<void> {
    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      this.options.logger.warn('VoIP: a call is not in the history yet, the database does not answer');
      this.writes.noAnswer();
    }, ANSWER_MS);
    timer.unref();
    try {
      await (entry.notice ? this.upsertNotice(entry) : this.upsert(entry.record));
      // Otherwise it went on meanwhile, and there is something newer to save.
      if (this.unsaved.get(id) === entry) this.unsaved.delete(id);
    } catch (error) {
      this.retryLater(id, error);
    }
    clearTimeout(timer);
    this.saving.delete(id);
    this.writes.release(isLate);
    if (!this.unsaved.size) this.whenSaved.splice(0).forEach((resolve) => resolve());
    this.writeNext();
  }

  private retryLater(id: string, error: unknown) {
    const entry = this.unsaved.get(id);
    if (!entry) return;
    if ((error as { code?: string })?.code === NO_INSTANCE) {
      this.unsaved.delete(id);
      return;
    }
    if (!entry.tries) {
      this.options.logger.warn(`VoIP: a call is not in the history yet, trying again: ${shortErrorReason(error)}`);
    }
    const wait = RETRIES_MS[Math.min(entry.tries++, RETRIES_MS.length - 1)];
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      this.writeNext();
    }, wait);
    entry.timer.unref();
  }

  private async upsertNotice({ record, notice }: Unsaved): Promise<void> {
    const known = record.callId && (await this.knownCall(record));
    if (!known) return notice === 'call' ? this.upsert(record) : undefined;
    if (!isUnfinished(known)) return;
    const { id, createdAt, peer, error } = known;
    await this.upsert({ ...record, id, createdAt, peer, error });
  }

  /** The call that a notice is about, if it rang here. Whoever calls can repeat a `callId`: the time has to fit too. */
  private async knownCall({ id, callId, peer, createdAt }: CallRecord): Promise<StoredCall | undefined> {
    const live = new Set(this.options.live().map((record) => record.id));
    const at = createdAt.getTime();
    const found = await this.options.db.voipCall.findMany({
      where: {
        instanceId: this.options.instanceId(),
        callId,
        direction: 'incoming',
        createdAt: { gte: new Date(at - LONGEST_CALL_MS), lte: new Date(at + NOTICE_MARGIN_MS) },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    return found.find((call) => {
      const end = (call.endedAt ?? call.createdAt).getTime();
      return call.id === id || (!live.has(call.id) && at <= end + NOTICE_MARGIN_MS && isSamePerson(call.peer, peer));
    });
  }

  private async upsert({ id, transfer, ...record }: CallRecord): Promise<void> {
    const peerNumber = digitsOf(record.peer) ?? (await this.confirmedNumber(record.peer));
    const data = {
      ...record,
      // Left as they were if they are not known now, as before the connection is open.
      peerNumber,
      ownNumber: record.ownNumber ?? undefined,
      transfer: (transfer ?? undefined) as unknown as Prisma.InputJsonObject,
    };
    await this.options.db.voipCall.upsert({
      where: { id },
      create: { ...data, id, instanceId: this.options.instanceId() },
      update: data,
    });
  }

  private async confirmedNumber(peer: string | null): Promise<string | undefined> {
    if (!peer?.endsWith('@lid')) return undefined;
    try {
      return await this.options.confirmedNumber?.(peer);
    } catch {
      return undefined;
    }
  }

  /** The newest calls first. */
  async page({ direction, since, until, limit = DEFAULT_PAGE, cursor }: HistoryQuery) {
    const [at, id] = cursor?.split('_') ?? [];
    const last = at && new Date(Number(at));
    // Before anything is awaited: one that ends meanwhile was in progress when it was asked for.
    const live = this.liveCalls();
    // And one that is saved meanwhile was read as it was before.
    const unsaved = new Map([...this.unsaved].map(([id, { record }]) => [id, record]));
    const query = this.options.db.voipCall.findMany({
      where: {
        instanceId: this.options.instanceId(),
        direction,
        AND: [
          { createdAt: { gte: limitOf('since', since), lte: limitOf('until', until) } },
          last ? { createdAt: { lte: last }, OR: [{ createdAt: { lt: last } }, { id: { lt: id } }] } : {},
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const rows = await this.read(query);
    const page = rows.slice(0, limit);
    const oldest = page[page.length - 1];
    const recordings = await Promise.all(page.map((row) => this.recordingFile(row)));
    // The ones that began after that are in progress too.
    const calls = new Map([...live, ...this.liveCalls()]);
    return {
      calls: page.map((row, i) =>
        this.view(row, row.endedAt ? undefined : (unsaved.get(row.id) ?? calls.get(row.id)), recordings[i]?.bytes),
      ),
      nextCursor: rows.length > limit ? `${oldest.createdAt.getTime()}_${oldest.id}` : null,
    };
  }

  private liveCalls() {
    return new Map(this.options.live().map((record) => [record.id, record]));
  }

  /** The message of the database has its address and the paths of the server. */
  private async read<T>(query: PromiseLike<T>): Promise<T> {
    try {
      return await query;
    } catch (error) {
      this.options.logger.error(`VoIP: the call history could not be read: ${shortErrorReason(error)}`);
      throw new InternalServerErrorException('The call history could not be read');
    }
  }

  private view(row: StoredCall, live: CallRecord | undefined, bytes: number | undefined) {
    const newer = this.unsaved.get(row.id)?.record ?? live;
    const call = newer ? { ...row, ...newer, peerNumber: row.peerNumber, ownNumber: row.ownNumber } : row;
    const { activeAt, endedAt } = call;
    const isCut = !endedAt && !live;
    return {
      id: call.id,
      callId: call.callId,
      direction: call.direction,
      peer: call.peer,
      peerNumber: call.peerNumber,
      ownNumber: call.ownNumber,
      status: isCut ? 'interrupted' : call.status,
      createdAt: call.createdAt,
      activeAt,
      endedAt,
      durationMs: endedAt ? (activeAt ? Math.max(0, endedAt.getTime() - activeAt.getTime()) : 0) : null,
      endReason: call.endedBy ? { by: call.endedBy, ...(call.endReason && { reason: call.endReason }) } : null,
      error: call.error,
      recording:
        bytes === undefined ? { available: false } : { available: true, bytes, durationMs: pcmDurationMs(bytes) },
      transfer: call.transfer,
      transferOfId: call.transferOfId,
    };
  }

  /** The file of a recording that ended, if it is still on the disk: it can be deleted before the call is. */
  private async recordingFile({ id, instanceId, recordingFile }: StoredCall) {
    if (!recordingFile || this.options.isRecording(id)) return undefined;
    try {
      return await this.options.recordings.find(instanceId, recordingFile);
    } catch (error) {
      this.options.logger.error(`VoIP: a recording could not be read: ${error?.message ?? error}`);
      return undefined;
    }
  }

  /** The recording of one call, whatever others have the same `callId`. */
  async recordingOf(id: string): Promise<{ callId: string; file: string }> {
    if (this.options.isRecording(id)) throw new BadRequestException(`The recording of ${id} is not finished`);
    const where = { id, instanceId: this.options.instanceId() };
    const call = await this.read(this.options.db.voipCall.findFirst({ where }));
    if (!call) throw new NotFoundException(`Call ${id} not found`);
    const file = await this.recordingFile(call);
    if (!file) throw new NotFoundException(`Call ${id} has no recording`);
    return { callId: call.callId, file: file.path };
  }
}

/** The databases do not store every date that the format allows. */
function limitOf(name: string, iso: string | undefined): Date | undefined {
  if (iso === undefined) return undefined;
  const time = Date.parse(iso);
  if (!(time >= 0 && time < 1e13)) throw new BadRequestException(`${name} is not a valid date`);
  return new Date(time);
}

interface RetentionOptions {
  db: Pick<PrismaRepository, 'voipCall'>;
  /** Days to keep a call. 0 keeps them until their instance is deleted, as the messages. */
  days: number;
  instanceIds: () => Promise<string[]>;
  logger: { info(value: unknown): void; warn(value: unknown): void };
}

/** Deletes the old calls, now and every day, if there is a limit. */
export async function startHistoryRetention({ db, days, instanceIds, logger }: RetentionOptions): Promise<void> {
  if (!days) return;
  let isSweeping = false;
  const sweep = async () => {
    // The one of yesterday can still be waiting for the database.
    if (isSweeping) return;
    isSweeping = true;
    try {
      const createdAt = { lt: new Date(Date.now() - days * DAY_MS) };
      let deleted = 0;
      for (const instanceId of await instanceIds()) {
        try {
          for (let count = DELETE_BATCH; count === DELETE_BATCH; ) {
            ({ count } = await db.voipCall.deleteMany({ where: { instanceId, createdAt }, limit: DELETE_BATCH }));
            deleted += count;
            if (count === DELETE_BATCH) await new Promise((resolve) => setTimeout(resolve, DELETE_PAUSE_MS));
          }
        } catch (error) {
          logger.warn(`Call history of instance ${instanceId} could not be cleaned up: ${shortErrorReason(error)}`);
        }
      }
      if (deleted) logger.info(`Call history: ${deleted} deleted, older than ${days} days`);
    } catch (error) {
      logger.warn(`Call history could not be cleaned up: ${shortErrorReason(error)}`);
    } finally {
      isSweeping = false;
    }
  };
  setInterval(() => void sweep(), DAY_MS).unref();
  await sweep();
}
