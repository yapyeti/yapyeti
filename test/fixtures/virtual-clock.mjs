// Loaded in a connector before its code: time only passes when the test says so, however slow the machine is. It covers
// `performance.now` and `setInterval`, which decide what a connector does with the audio.
let now = 0;
const intervals = new Set();

performance.now = () => now;
globalThis.setInterval = (run, ms) => {
  const interval = { run, ms, next: now + ms };
  intervals.add(interval);
  return interval;
};
globalThis.clearInterval = (interval) => intervals.delete(interval);

process.on('message', (ms) => {
  now += ms;
  for (const interval of intervals) {
    if (interval.next > now) continue;
    interval.next = now + interval.ms; // late ones run once, as in Node
    interval.run();
  }
  process.send(now);
});
