// Makes and measures tones: s16le, 16 kHz, mono.
export const RATE = 16_000;
const AMPLITUDE = 8_000;
const WINDOW_MS = 20;

export function tone(hz, ms, fromMs = 0) {
  const pcm = Buffer.alloc((ms * RATE * 2) / 1_000);
  const first = (fromMs * RATE) / 1_000;
  for (let i = 0; i < pcm.length / 2; i++) {
    pcm.writeInt16LE(Math.round(AMPLITUDE * Math.sin((2 * Math.PI * hz * (first + i)) / RATE)), i * 2);
  }
  return pcm;
}

export function wav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** The samples of a WAV. A recorder that was killed leaves its sizes at zero, so they are not read. */
export const samples = (file) => file.subarray(file.indexOf('data') + 8);

/** Amplitude of one frequency (Goertzel), from 0 to about 1 for the tones made here. */
function level(pcm, start, count, hz) {
  const k = 2 * Math.cos((2 * Math.PI * hz) / RATE);
  let a = 0;
  let b = 0;
  for (let i = 0; i < count; i++) [a, b] = [pcm.readInt16LE((start + i) * 2) + k * a - b, a];
  return (2 * Math.sqrt(a * a + b * b - k * a * b)) / count / AMPLITUDE;
}

/**
 * Where a tone is heard, the silences inside it, and how much of another frequency comes with it. That one has to be far
 * away, 560 Hz or more: any cut sounds like all the frequencies near the tone. `gaps` are [first byte, last byte].
 */
export function measure(pcm, hz, otherHz) {
  const count = (WINDOW_MS * RATE) / 1_000;
  const heard = [];
  let other = 0;
  for (let start = 0; (start + count) * 2 <= pcm.length; start += count) {
    heard.push(level(pcm, start, count, hz) > 0.3);
    other = Math.max(other, heard.at(-1) ? level(pcm, start, count, otherHz) : 0);
  }
  const first = heard.indexOf(true);
  const last = heard.lastIndexOf(true);
  const inside = first < 0 ? [] : heard.slice(first, last + 1);
  const gaps = [];
  inside.forEach((on, i) => {
    if (on) return;
    const at = (first + i) * count * 2;
    if (gaps.at(-1)?.[1] === at) gaps.at(-1)[1] += count * 2;
    else gaps.push([at, at + count * 2]);
  });
  return {
    hz,
    heardMs: inside.filter(Boolean).length * WINDOW_MS,
    missingMs: inside.filter((on) => !on).length * WINDOW_MS,
    otherLevel: Number(other.toFixed(3)),
    gaps,
    span: [first * count * 2, (last + 1) * count * 2],
  };
}
