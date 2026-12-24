// Splits the call PCM that comes over the socket into whole 20 ms frames for LiveKit. No dependencies, so the
// unit tests can load it without LiveKit.

export const SAMPLE_RATE = 16_000;
export const FRAME_SAMPLES = 320; // 20 ms
export const FRAME_BYTES = FRAME_SAMPLES * 2;

/**
 * Keeps any remainder for the next chunk. Each frame gets its own ArrayBuffer: rtc-node hands LiveKit a pointer
 * to the start of `frame.data.buffer` and ignores the view's offset, so a view into a pooled Buffer would send
 * whatever else sits in that pool (the agent then hears nothing it can recognise).
 */
export class Framer {
  pending = Buffer.alloc(0);

  /** @returns {Int16Array[]} */
  push(chunk) {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    const frames = [];
    while (this.pending.length >= FRAME_BYTES) {
      const own = new ArrayBuffer(FRAME_BYTES);
      new Uint8Array(own).set(this.pending.subarray(0, FRAME_BYTES));
      frames.push(new Int16Array(own));
      this.pending = this.pending.subarray(FRAME_BYTES);
    }
    return frames;
  }
}

/** Close reasons must fit in 123 bytes; keep them short and ASCII. */
export function closeReason(why) {
  return String(why).replace(/[^\x20-\x7e]/g, '?').slice(0, 120);
}
