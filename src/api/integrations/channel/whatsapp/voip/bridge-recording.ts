import { Writable } from 'node:stream';

const BLOCK_BYTES = 640; // 20 ms of mono 16 kHz signed PCM
const MAX_BYTES = BLOCK_BYTES * 100;

// Keep the two sources on one clock, including pauses. Bound each queue and
// skip blocks on disk congestion so recording cannot stall the conversation.
export class BridgeRecording {
  droppedBytes = 0;
  private caller = Buffer.alloc(0);
  private agent = Buffer.alloc(0);
  /** What is left in `agent` of the voice from before the answer, which comes all at once. */
  private greetingBytes = 0;
  private next = performance.now() + 20;
  /** There is voice since the last turn of the timer. */
  private hasNewVoice = false;
  private readonly timer = setInterval(() => {
    this.advance();
    this.hasNewVoice = false;
  }, 20);

  private readonly output: Writable;

  constructor(output: Writable) {
    this.output = output;
    output.once('close', () => clearInterval(this.timer));
  }

  push(side: 'caller' | 'agent', pcm: Buffer) {
    // Two people heard at once arrive one after the other. If the process stops in between, writing the time that went
    // by would leave the first one alone in the file: only the first voice of each turn does it.
    if (!this.hasNewVoice) this.advance();
    this.hasNewVoice = true;
    const live = this[side].length - (side === 'agent' ? this.greetingBytes : 0);
    // What is overdue leaves the queue at the next turn.
    const room = Math.max(0, MAX_BYTES + this.overdueBlocks * BLOCK_BYTES - live);
    this.droppedBytes += Math.max(0, pcm.length - room);
    this[side] = Buffer.concat([this[side], pcm.subarray(0, room)]);
  }

  /** Takes the voice from before the answer whole: it is played at its own pace, before any other. */
  pushGreeting(pcm: Buffer) {
    this.advance();
    this.agent = Buffer.concat([this.agent, pcm]);
    this.greetingBytes += pcm.length;
  }

  /** The voice waiting here will not be heard in the call either. */
  clearAgent() {
    this.advance();
    this.agent = Buffer.alloc(0);
    this.greetingBytes = 0;
  }

  private get overdueBlocks(): number {
    return Math.max(0, Math.floor((performance.now() - this.next) / 20) + 1);
  }

  private advance() {
    const now = performance.now();
    while (this.next <= now) {
      this.tick(false);
      this.next += 20;
    }
  }

  private tick(flushing: boolean) {
    const block = Buffer.alloc(BLOCK_BYTES);
    for (let i = 0; i < BLOCK_BYTES; i += 2) {
      const a = i + 1 < this.caller.length ? this.caller.readInt16LE(i) : 0;
      const b = i + 1 < this.agent.length ? this.agent.readInt16LE(i) : 0;
      block.writeInt16LE(Math.max(-32768, Math.min(32767, a + b)), i);
    }
    this.caller = this.caller.subarray(BLOCK_BYTES);
    this.agent = this.agent.subarray(BLOCK_BYTES);
    this.greetingBytes = Math.max(0, this.greetingBytes - BLOCK_BYTES);
    if (this.output.writable && (flushing || !this.output.writableNeedDrain)) this.output.write(block);
    else this.droppedBytes += BLOCK_BYTES;
  }

  end() {
    clearInterval(this.timer);
    this.advance();
    // The rest of the greeting was never heard: with it, the recording would last longer than the call.
    if (this.greetingBytes) this.clearAgent();
    while (this.caller.length || this.agent.length) this.tick(true);
    this.output.end();
  }
}
