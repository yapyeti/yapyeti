// Tells if this machine freezes: a voice that has to be played every 20 ms is cut when nothing runs for a while, and no
// program can avoid it. It sleeps 10 ms again and again, and writes down each time that it wakes up much later.
//
//   node freezes.mjs [seconds]        60 by default; 0 goes on until it is stopped
const SLEEP_MS = 10;
const FROZEN_MS = 40; // waking up later than this is not a normal delay

const seconds = Number(process.argv[2] ?? 60);
const startedAt = performance.now();
let last = startedAt;
let count = 0;
let total = 0;
let worst = 0;

setInterval(() => {
  const now = performance.now();
  const lateMs = Math.round(now - last - SLEEP_MS);
  last = now;
  if (lateMs > FROZEN_MS) {
    count++;
    total += lateMs;
    worst = Math.max(worst, lateMs);
    console.log(`${new Date().toISOString()} frozen ${lateMs} ms`);
  }
  if (!seconds || now - startedAt < seconds * 1_000) return;
  const share = (total / (now - startedAt)) * 100;
  console.log(`${count} freezes, ${total} ms in all (${share.toFixed(1)} % of the time), the longest ${worst} ms`);
  process.exit();
}, SLEEP_MS);
