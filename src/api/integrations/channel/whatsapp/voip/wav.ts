import { createWriteStream, promises as fs, WriteStream } from 'fs';
import { Writable } from 'stream';

/** The call audio baileys-voip hands out: signed 16-bit little-endian PCM, mono, 16 kHz. */
export const CALL_SAMPLE_RATE = 16_000;
export const CALL_CHANNELS = 1;
export const CALL_BITS_PER_SAMPLE = 16;

export const WAV_HEADER_BYTES = 44;

/** A canonical 44-byte RIFF/WAVE header for `dataBytes` bytes of PCM. */
export function wavHeader(
  dataBytes: number,
  sampleRate = CALL_SAMPLE_RATE,
  channels = CALL_CHANNELS,
  bitsPerSample = CALL_BITS_PER_SAMPLE,
): Buffer {
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

/** Milliseconds of call audio in `dataBytes` bytes of PCM. */
export function pcmDurationMs(dataBytes: number, sampleRate = CALL_SAMPLE_RATE): number {
  const bytesPerSecond = sampleRate * CALL_CHANNELS * (CALL_BITS_PER_SAMPLE / 8);
  return Math.round((dataBytes * 1000) / bytesPerSecond);
}

/**
 * Writes call PCM to a WAV file. The header is written first with a zero length and patched with the
 * real sizes once the PCM ends. If it is cut before that, the sizes stay at zero and `RecordingStore.read` fills them in.
 */
export class WavFileWriter extends Writable {
  private readonly file: WriteStream;
  private dataBytes = 0;
  private opened: Promise<void>;

  constructor(public readonly path: string) {
    super();
    this.file = createWriteStream(path, { flags: 'wx', mode: 0o600 });
    this.opened = new Promise((resolve, reject) => {
      this.file.once('open', () => resolve());
      this.file.once('error', reject);
    });
    // Awaited in _final; this only keeps an early open failure from being an unhandled rejection.
    this.opened.catch(() => undefined);
    // A disk error ends the recording, never the process.
    this.file.on('error', (error) => this.destroy(error));
    this.file.write(wavHeader(0));
  }

  /** Bytes of PCM written so far. */
  get bytes(): number {
    return this.dataBytes;
  }

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.dataBytes += chunk.length;
    this.file.write(chunk, (error) => callback(this.cause(error)));
  }

  /**
   * Why the file failed. It only reports its error once closed, and until then it answers every write with "the stream
   * was destroyed".
   */
  private cause(error?: Error | null): Error | null | undefined {
    return error && (this.file.errored ?? error);
  }

  _final(callback: (error?: Error | null) => void): void {
    this.opened
      .then(
        () =>
          new Promise<void>((resolve, reject) => {
            this.file.end((error?: Error | null) => (error ? reject(this.cause(error)) : resolve()));
          }),
      )
      .then(async () => {
        const handle = await fs.open(this.path, 'r+');
        try {
          await handle.write(wavHeader(this.dataBytes), 0, WAV_HEADER_BYTES, 0);
        } finally {
          await handle.close();
        }
      })
      .then(
        () => callback(),
        (error) => callback(error),
      );
  }
}
