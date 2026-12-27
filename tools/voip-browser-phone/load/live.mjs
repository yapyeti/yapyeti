// Goes into the phone only under load: with SIGUSR2 it says what is still in use, after taking out what is not.
process.on('SIGUSR2', () => {
  globalThis.gc();
  const { heapUsed, external } = process.memoryUsage();
  console.log(`live memory: ${((heapUsed + external) / 1_048_576).toFixed(2)}`);
});
