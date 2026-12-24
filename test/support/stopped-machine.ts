import { afterEach, beforeEach } from 'vitest';

/** The whole process stops, as when the machine takes its core away: the clock goes on, and nothing else does. */
export const stopMachine = (ms = 500) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// With this variable every test runs with one stop, so many milliseconds after it starts:
//   STOP_MACHINE_AT=30 npx vitest run
if (process.env.STOP_MACHINE_AT) {
  // The tests change them for simulated ones.
  const { setTimeout: start, clearTimeout: end } = globalThis;
  let timer: NodeJS.Timeout;
  beforeEach(() => void (timer = start(stopMachine, Number(process.env.STOP_MACHINE_AT))));
  afterEach(() => end(timer));
}
