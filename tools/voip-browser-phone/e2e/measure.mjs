const WINDOW_MS = 20;

/** Amplitude of a frequency in a piece (Goertzel). */
function amplitude(samples, start, count, rate, hz) {
  const k = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let a = 0;
  let b = 0;
  for (let i = start; i < start + count; i++) [a, b] = [samples[i] + k * a - b, a];
  return (2 * Math.sqrt(Math.max(0, a * a + b * b - k * a * b))) / count;
}

/**
 * For how long a tone is heard, and for how long the other one is. A tone counts where it is most of the sound: how loud
 * it is changes with the volume that the browser sets by itself.
 */
export function measure(samples, rate, hz, otherHz) {
  const count = Math.round((WINDOW_MS * rate) / 1_000);
  const result = { totalMs: Math.round((samples.length / rate) * 1_000), heardMs: 0, otherMs: 0, peak: 0 };
  for (let start = 0; start + count <= samples.length; start += count) {
    let power = 0;
    for (let i = start; i < start + count; i++) power += samples[i] ** 2;
    power /= count;
    const isMost = (level) => level > 0.01 && level ** 2 / 2 > power * 0.6;
    const level = amplitude(samples, start, count, rate, hz);
    if (isMost(level)) result.heardMs += WINDOW_MS;
    if (isMost(amplitude(samples, start, count, rate, otherHz))) result.otherMs += WINDOW_MS;
    result.peak = Math.max(result.peak, Number(level.toFixed(3)));
  }
  return result;
}
