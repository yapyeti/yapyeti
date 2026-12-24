import { BLOCK_MS, BYTES_PER_MS, PLAYER_FRAME_MS, VoiceOutput } from './agent-voice';

/** Voice waiting to be heard past this is late: the oldest is thrown away, whatever it is. */
const MAX_DELAY_MS = 250;
/**
 * Handed to the player ahead of time. It cannot give audio back, so the rest waits here, and so does less than a
 * frame: the player would keep it through a stall and play it late.
 */
const PLAYER_LEAD_MS = 2 * PLAYER_FRAME_MS;
const FRAME_BYTES = PLAYER_FRAME_MS * BYTES_PER_MS;

/**
 * Takes the voice of a person to another call. Two people talking need a short delay more than a whole sentence, so
 * unlike AgentVoice it never builds a cushion and never holds more than a quarter of a second.
 */
export class VoiceRelay {
  /** Voice thrown away for being late. */
  lateBytes = 0;
  private queue: Buffer[] = [];
  private rest: Buffer = Buffer.alloc(0);
  private writtenMs = 0;
  private stopped = false;
  private readonly output: VoiceOutput;
  private readonly heard?: (pcm: Buffer) => void;
  /** Only this hands audio over: what comes in a burst after a stall is all here before the oldest of it is chosen. */
  private readonly timer = setInterval(() => this.release(), BLOCK_MS);

  /**
   * `play` starts playing a new, empty output in place of the one before. `heard` gets the voice as the player takes
   * it, without what came late: a recording of what came in would fall behind the call for good after a stall.
   */
  constructor(play: () => VoiceOutput, heard?: (pcm: Buffer) => void) {
    this.output = play();
    this.heard = heard;
  }

  /** Returns the bytes thrown away. */
  push(pcm: Buffer): number {
    if (this.stopped) return 0;
    const pending = Buffer.concat([this.rest, pcm]);
    let offset = 0;
    for (; offset + FRAME_BYTES <= pending.length; offset += FRAME_BYTES) {
      this.queue.push(pending.subarray(offset, offset + FRAME_BYTES));
    }
    this.rest = pending.subarray(offset);
    let late = 0;
    while (this.queue.length && this.waitingBytes / BYTES_PER_MS + this.playerMs > MAX_DELAY_MS) {
      late += this.queue.shift().length;
    }
    this.lateBytes += late;
    return late;
  }

  /** Throws away what the player does not have yet. Returns the bytes. */
  clear(): number {
    const dropped = this.waitingBytes;
    this.queue = [];
    this.rest = Buffer.alloc(0);
    return dropped;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    this.clear();
    this.output.speaker.end();
  }

  private get waitingBytes(): number {
    return this.queue.length * FRAME_BYTES + this.rest.length;
  }

  private get playerMs(): number {
    return Math.max(0, this.writtenMs - this.output.resource.playbackDuration);
  }

  private release() {
    while (this.queue.length && this.playerMs < PLAYER_LEAD_MS) {
      const frame = this.queue.shift();
      this.output.speaker.write(frame);
      this.heard?.(frame);
      this.writtenMs += PLAYER_FRAME_MS;
    }
  }
}
