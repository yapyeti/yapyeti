import { BLOCK_BYTES, BLOCK_MS, BYTES_PER_MS, PAUSE_MS, peak, SILENCE_PEAK } from './agent-voice';

const MAX_EARLY_BYTES = 10_000 * BYTES_PER_MS;

/**
 * Keeps what a connector says before the call is answered, so a greeting sent as soon as it connects is not lost.
 * Silence before the first sound and long pauses are left out.
 */
export class EarlyVoice {
  private blocks: Buffer[] = [];
  private rest: Buffer = Buffer.alloc(0);
  private quietMs = PAUSE_MS;

  /** Returns the bytes of voice that did not fit. */
  push(pcm: Buffer): number {
    const pending = Buffer.concat([this.rest, pcm]);
    let lost = 0;
    let offset = 0;
    for (; offset + BLOCK_BYTES <= pending.length; offset += BLOCK_BYTES) {
      const block = pending.subarray(offset, offset + BLOCK_BYTES);
      const voiced = peak(block) >= SILENCE_PEAK;
      this.quietMs = voiced ? 0 : this.quietMs + BLOCK_MS;
      if (this.quietMs > PAUSE_MS) continue;
      if ((this.blocks.length + 1) * BLOCK_BYTES <= MAX_EARLY_BYTES) this.blocks.push(block);
      else if (voiced) lost += BLOCK_BYTES;
    }
    this.rest = pending.subarray(offset);
    return lost;
  }

  /** Hands over what was kept and starts again. */
  take(): Buffer {
    const kept = Buffer.concat([...this.blocks, this.rest]);
    this.clear();
    return kept;
  }

  clear(): void {
    this.blocks = [];
    this.rest = Buffer.alloc(0);
    this.quietMs = PAUSE_MS;
  }
}
