import { Writable } from 'node:stream';

import { VoipPcmResource } from './voip.types';

/** Call PCM is 32 bytes per millisecond (16 kHz, 16 bits, mono). */
export const BYTES_PER_MS = 32;
export const BLOCK_MS = 20;
export const BLOCK_BYTES = BLOCK_MS * BYTES_PER_MS;
/** The engine's player takes audio in frames of this length; with less than one it plays nothing. */
export const PLAYER_FRAME_MS = 60;
/**
 * Audio handed to the player ahead of time, enough for it to catch up after a short pause of this process. The
 * player cannot give audio back, so everything else waits here, where silence can still be skipped.
 */
const PLAYER_LEAD_MS = 5 * PLAYER_FRAME_MS;

/** Delay on a clean connection. */
const BASE_CUSHION_MS = 120;
/** Rides out a one second stall: the stall itself, a player frame and a block. */
const MAX_CUSHION_MS = 1_080;
/** Each stall asks for this many times its own length, since the next one is often longer than the first. */
const CUSHION_PER_STALL = 2.5;
/** A stall is forgotten after this long, and the delay it asked for is given back. */
const STALL_MEMORY_MS = 30_000;
/** Arrivals further apart than this ask for a bigger cushion; the smallest one covers the rest. */
const JITTER_MS = 100;
/** Arrivals further apart than this are reported as a stall. */
const STALL_MS = 200;
/**
 * After a stall this long, a sentence that ran dry waits for the whole cushion, so the next stall is not heard too.
 * After a shorter one it goes on at once, and the cushion grows in the next pause.
 */
const LONG_STALL_MS = 400;

/**
 * Voice is only thrown away past this delay, which takes several stalls in a row. What goes over the cushion is
 * recovered by skipping silence at the first pause, or cut short if the caller speaks.
 */
const MAX_DELAY_MS = 3_000;
/** Slack around the cushion before silence is skipped or added. */
const SLACK_MS = 2 * BLOCK_MS;

/** 20 ms whose loudest sample is under this are silence. */
export const SILENCE_PEAK = 200;
/** Silence this long is a pause between sentences; anything shorter is left alone. */
export const PAUSE_MS = 200;
/** The caller is talking over the agent once this loud for this long. */
const CALLER_VOICE_PEAK = 1_000;
const CALLER_TALKING_MS = 300;
/**
 * With a set cushion, the caller has interrupted the agent when they talked over it for this long, it is not long
 * since they did, and the agent has been silent for longer than a comma takes. Whoever has been loud for longer than
 * INTERRUPTION_MEMORY_MS is noise, not someone cutting in.
 */
const INTERRUPTION_MS = 500;
const INTERRUPTION_LATE_MS = 1_000;
const INTERRUPTION_MEMORY_MS = 5_000;
const INTERRUPTED_QUIET_MS = 300;
/** Silence this long ends what the caller was saying. */
const CALLER_PAUSE_MS = 300;

/** A set cushion that has not filled this long after it should have is played as it is: nothing else is coming. */
const FILL_GRACE_MS = 1_000;

/** After the last frame is handed to the engine, time for it to be sent before hanging up. */
const LAST_FRAME_MS = 100;

export interface AgentVoiceStats {
  /** The set cushion (VOIP_BRIDGE_CUSHION_MS); 0 when it adapts to the connection by itself. */
  cushionMs: number;
  /** Agent voice thrown away. Neither skipped silence nor what an interruption cuts short counts. */
  lostBytes: number;
  /** Old agent voice thrown away because the caller interrupted. */
  interruptedBytes: number;
  /** Times the connection sent nothing for 200 ms or more, heard or not. */
  stalls: number;
  /** Stalls that came while the agent was speaking and the caller did not hear. */
  coveredStalls: number;
  /** Times the caller heard the agent go silent in the middle of a sentence because its audio had not arrived. */
  cuts: number;
  /** Longest delay added between receiving the agent's voice and playing it. */
  maxDelayMs: number;
}

/** Where the voice is written, and what the player makes of it. */
export interface VoiceOutput {
  speaker: Writable;
  resource: VoipPcmResource;
}

interface Block {
  pcm: Buffer;
  voiced: boolean;
  /** It came before the call was answered, so nobody can have interrupted it. */
  early?: boolean;
}

export function peak(pcm: Buffer): number {
  let max = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) max = Math.max(max, Math.abs(pcm.readInt16LE(i)));
  return max;
}

/**
 * Holds the agent's voice between the bridge and the call's player, so stalls of the connection are not heard.
 *
 * The bridge sends without pause, silence included, so a late burst stays late for the rest of the call unless
 * something is skipped. The delay starts small, grows to about a second at the first stall and shrinks again by
 * skipping silence between sentences, never voice.
 *
 * With a set cushion the delay does not adapt: every sentence starts with that much voice waiting, and if it runs
 * out it fills again before going on.
 */
export class AgentVoice {
  readonly stats: AgentVoiceStats;

  private queue: Block[] = [];
  private rest: Buffer = Buffer.alloc(0);
  private stalls: { at: number; cushionMs: number }[] = [];
  private lastArrival?: number;
  private lastTick = performance.now();
  /** Time this process was stopped since audio last arrived. */
  private stoppedMs = 0;
  /** How long the last stall was. */
  private lastStallMs = 0;
  /** Silence at the end of what has arrived. */
  private arrivedQuietMs = PAUSE_MS;
  /** Delay when audio last arrived: what the next stall can use up. */
  private depthMs = 0;

  /** Waiting for the cushion to fill, since `fillingSince` if anything has arrived. */
  private filling = true;
  private fillingSince?: number;
  /** Since when the player has had less than a frame left. */
  private drySince?: number;
  /** The voice ran dry in the middle of a sentence; a cut once more voice comes. */
  private cut = false;

  private output: VoiceOutput;
  private releasedMs = 0;
  private voicedUntilMs = 0;
  /** Where the voice from before the answer ends in what the player was given. */
  private earlyUntilMs = 0;
  private voicedAt = -Infinity;
  private quietMs = PAUSE_MS;
  private callerTalkingMs = 0;
  private callerTalkingSince = -Infinity;
  private callerVoiceAt = -Infinity;

  private stopped = false;
  private finished?: () => void;
  private finishBy = 0;
  private readonly timer = setInterval(() => this.tick(), BLOCK_MS);

  /** `play` starts playing a new, empty output in place of the one before, and what that one still held is gone. */
  constructor(
    private readonly play: () => VoiceOutput,
    private readonly setCushionMs = 0,
  ) {
    this.output = play();
    this.stats = {
      cushionMs: setCushionMs,
      lostBytes: 0,
      interruptedBytes: 0,
      stalls: 0,
      coveredStalls: 0,
      cuts: 0,
      maxDelayMs: 0,
    };
  }

  /** Takes audio from the bridge. Returns the bytes of voice thrown away. */
  push(pcm: Buffer): number {
    // The socket may still deliver what was on its way when the call ended.
    if (this.stopped) return 0;
    this.noteArrival();
    const lostBefore = this.stats.lostBytes;
    this.split(pcm, (block) => this.enqueue(block));
    const interrupted = this.interrupted ? this.dropAll() : 0;
    this.release();
    return this.stats.lostBytes - lostBefore + interrupted;
  }

  /** Takes the voice that came before the call was answered. All of it is played, however long it is. */
  pushEarly(pcm: Buffer): void {
    this.noteArrival();
    this.split(pcm, (block) => {
      const voiced = peak(block) >= SILENCE_PEAK;
      this.arrivedQuietMs = voiced ? 0 : this.arrivedQuietMs + BLOCK_MS;
      this.queue.push({ pcm: block, voiced, early: true });
    });
    this.release();
  }

  private split(pcm: Buffer, take: (block: Buffer) => void) {
    const pending = Buffer.concat([this.rest, pcm]);
    let offset = 0;
    for (; offset + BLOCK_BYTES <= pending.length; offset += BLOCK_BYTES) {
      take(pending.subarray(offset, offset + BLOCK_BYTES));
    }
    this.rest = pending.subarray(offset);
    this.depthMs = this.delayMs;
    this.stats.maxDelayMs = Math.max(this.stats.maxDelayMs, Math.round(this.depthMs));
  }

  /** Throws away, at the request of the agent, what has not been heard. Returns the bytes of voice thrown away. */
  clear(): number {
    if (this.stopped) return 0;
    this.rest = Buffer.alloc(0);
    return this.dropAll();
  }

  /**
   * Takes the caller's audio. Someone who interrupts the agent must not go on hearing old voice. Once the agent has
   * stopped, what a run of stalls may have added past the cushion is cut short; a set cushion is thrown away whole,
   * as the agent's silence comes in. Returns the bytes of voice thrown away.
   */
  callerAudio(pcm: Buffer): number {
    const ms = pcm.length / BYTES_PER_MS;
    const loud = peak(pcm) >= CALLER_VOICE_PEAK;
    if (this.setCushionMs) {
      if (loud) this.noteCallerVoice(ms);
      return 0;
    }
    this.callerTalkingMs = loud
      ? Math.min(CALLER_TALKING_MS, this.callerTalkingMs + ms)
      : Math.max(0, this.callerTalkingMs - ms);
    if (this.callerTalkingMs < CALLER_TALKING_MS || this.arrivedQuietMs < PAUSE_MS) return 0;
    const before = this.stats.interruptedBytes;
    while (this.queue.length && !this.queue[0].early && this.delayMs > MAX_CUSHION_MS + SLACK_MS) {
      const block = this.queue.shift();
      if (block.voiced) this.stats.interruptedBytes += block.pcm.length;
    }
    return this.stats.interruptedBytes - before;
  }

  private noteCallerVoice(ms: number) {
    const now = performance.now();
    if (now - this.callerVoiceAt >= CALLER_PAUSE_MS) {
      this.callerTalkingSince = now;
      this.callerTalkingMs = 0;
    }
    this.callerTalkingMs += ms;
    this.callerVoiceAt = now;
  }

  /**
   * The agent has just stopped, with voice still to be played, because someone talked over it. The audio alone
   * cannot tell this from a sentence that ended by itself while the caller was talking: its last part is lost too.
   */
  private get interrupted(): boolean {
    if (!this.setCushionMs || this.callerTalkingMs < INTERRUPTION_MS) return false;
    if (this.arrivedQuietMs < INTERRUPTED_QUIET_MS || !this.voiceLeft) return false;
    if (this.queue.some((block) => block.early)) return false;
    const now = performance.now();
    const overTheAgent = this.callerTalkingSince < now - this.arrivedQuietMs;
    const recent = now - this.callerVoiceAt < INTERRUPTION_LATE_MS;
    return overTheAgent && recent && now - this.callerTalkingSince < INTERRUPTION_MEMORY_MS;
  }

  private get voiceLeft(): boolean {
    return this.output.resource.playbackDuration < this.voicedUntilMs || this.queue.some((block) => block.voiced);
  }

  /** Throws away the cushion, with what the player holds, and fills it again with what comes next. */
  private dropAll(): number {
    const waiting = this.queue.filter((block) => block.voiced).length * BLOCK_BYTES;
    const inPlayer = Math.max(0, this.voicedUntilMs - this.output.resource.playbackDuration) * BYTES_PER_MS;
    this.stats.interruptedBytes += waiting + inPlayer;
    this.queue = [];
    this.output = this.play();
    this.releasedMs = 0;
    this.voicedUntilMs = 0;
    this.earlyUntilMs = 0;
    this.quietMs = PAUSE_MS;
    this.cut = false;
    this.refill();
    return waiting + inPlayer;
  }

  /** The player has nothing to play: the caller is hearing silence. */
  ranDry(): void {
    if (this.quietMs < PAUSE_MS) this.cut = true;
  }

  /** Plays what is left and then calls `done`; at once when no voice is left. */
  finish(done: () => void): void {
    if (this.rest.length) this.queue.push({ pcm: this.rest, voiced: peak(this.rest) >= SILENCE_PEAK });
    this.rest = Buffer.alloc(0);
    while (this.queue.length && !this.queue[this.queue.length - 1].voiced) this.queue.pop();
    const now = performance.now();
    if (!this.voicePending && now - this.voicedAt > PLAYER_LEAD_MS + LAST_FRAME_MS) {
      this.stop();
      done();
      return;
    }
    this.filling = false;
    this.finished = done;
    this.finishBy = now + this.earlyMs + MAX_DELAY_MS + PLAYER_LEAD_MS;
    this.tick();
  }

  /** Throws away what is left. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.queue = [];
    this.finished = undefined;
    this.output.speaker.end();
  }

  private get playerMs(): number {
    return Math.max(0, this.releasedMs - this.output.resource.playbackDuration);
  }

  private get delayMs(): number {
    return this.queue.length * BLOCK_MS + this.playerMs;
  }

  /** Voice from before the answer that is still to be played. */
  private get earlyMs(): number {
    const queued = this.queue.filter((block) => block.early).length * BLOCK_MS;
    return queued + Math.max(0, this.earlyUntilMs - this.output.resource.playbackDuration);
  }

  private get cushionMs(): number {
    if (this.setCushionMs) return this.setCushionMs;
    return Math.max(BASE_CUSHION_MS, ...this.stalls.map((stall) => stall.cushionMs));
  }

  private get voicePending(): boolean {
    return this.queue.length > 0 || this.output.resource.playbackDuration < this.voicedUntilMs;
  }

  private noteArrival() {
    const now = performance.now();
    this.notePause(now);
    const gap = now - (this.lastArrival ?? now) - this.stoppedMs;
    this.lastArrival = now;
    this.stoppedMs = 0;
    if (gap >= STALL_MS) {
      this.stats.stalls++;
      const heard = this.cut || (this.filling && this.quietMs < PAUSE_MS);
      if (this.arrivedQuietMs < PAUSE_MS && !heard) this.stats.coveredStalls++;
    }
    if (gap >= JITTER_MS) {
      this.lastStallMs = gap;
      const cushionMs = Math.min(MAX_CUSHION_MS, BASE_CUSHION_MS + CUSHION_PER_STALL * gap);
      this.stalls.push({ at: now, cushionMs });
    }
    if (this.filling) this.fillingSince ??= now;
  }

  /** While this process is stopped nothing arrives and nothing plays: that is not a stall of the connection. */
  private notePause(now: number) {
    const late = now - this.lastTick - BLOCK_MS;
    this.lastTick = now;
    if (late > BLOCK_MS) this.stoppedMs += late;
  }

  private enqueue(pcm: Buffer) {
    const block = { pcm, voiced: peak(pcm) >= SILENCE_PEAK };
    this.arrivedQuietMs = block.voiced ? 0 : this.arrivedQuietMs + BLOCK_MS;
    if (this.cut && block.voiced) this.stats.cuts++;
    if (block.voiced || this.arrivedQuietMs >= PAUSE_MS) this.cut = false;
    if (this.delayMs - this.earlyMs + BLOCK_MS > MAX_DELAY_MS) {
      const silent = block.voiced ? this.queue.findIndex((queued) => !queued.voiced && !queued.early) : -1;
      if (silent < 0) return this.discard(block);
      this.queue.splice(silent, 1);
    }
    this.queue.push(block);
  }

  private discard(block: Block) {
    if (block.voiced) this.stats.lostBytes += block.pcm.length;
  }

  private tick() {
    const now = performance.now();
    this.notePause(now);
    this.stalls = this.stalls.filter((stall) => now - stall.at < STALL_MEMORY_MS);
    if (this.finished) return this.playOut(now);
    const dry = !this.filling && !this.queue.length && this.playerMs < PLAYER_FRAME_MS;
    this.drySince = dry ? (this.drySince ?? now) : undefined;
    // The player may still be a frame away from missing it, and audio that comes in that time is not late.
    if (dry && now - this.drySince > PLAYER_FRAME_MS) {
      this.refill();
    }
    // In a pause, a longer silence is not heard: the time to reach a cushion that has just grown.
    if (!this.filling && this.inPause && this.depthMs < this.cushionMs - SLACK_MS) this.refill(now);
    this.release();
  }

  private playOut(now: number) {
    this.release();
    if (!this.queue.length) this.output.speaker.end();
    if (this.voicePending && now < this.finishBy) return;
    const done = this.finished;
    this.stop();
    setTimeout(done, LAST_FRAME_MS);
  }

  private refill(since?: number) {
    this.filling = true;
    this.fillingSince = since;
  }

  private get filled(): boolean {
    if (this.fillingSince === undefined) return false;
    if (this.setCushionMs) {
      const overdue = performance.now() - this.fillingSince >= this.setCushionMs + FILL_GRACE_MS;
      return this.delayMs >= this.setCushionMs || overdue;
    }
    const midSentence = this.quietMs < PAUSE_MS;
    const cushionMs = midSentence && this.lastStallMs < LONG_STALL_MS ? BASE_CUSHION_MS : this.cushionMs;
    return this.queue.length * BLOCK_MS >= cushionMs || performance.now() - this.fillingSince >= cushionMs;
  }

  /** Between sentences: the last audio handed over was silence, and what comes next is not voice. */
  private get inPause(): boolean {
    return this.quietMs >= PAUSE_MS && !this.queue[0]?.voiced;
  }

  /** Hands the player what it needs next, skipping silence while the delay is longer than the cushion. */
  private release() {
    if (this.filling && !this.filled) return;
    this.filling = false;
    while (this.queue.length && this.playerMs < PLAYER_LEAD_MS) {
      const skip = this.inPause && this.delayMs > this.cushionMs + SLACK_MS;
      const block = this.queue.shift();
      if (skip) {
        this.depthMs -= BLOCK_MS;
        continue;
      }
      this.output.speaker.write(block.pcm);
      this.releasedMs += block.pcm.length / BYTES_PER_MS;
      if (block.early) this.earlyUntilMs = this.releasedMs;
      if (block.voiced) {
        this.voicedUntilMs = this.releasedMs;
        this.voicedAt = performance.now();
      }
      this.quietMs = block.voiced ? 0 : this.quietMs + BLOCK_MS;
    }
  }
}
