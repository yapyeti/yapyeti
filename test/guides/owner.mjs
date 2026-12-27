// Loaded in the programs that the stand-in of Docker starts: they end when the test that wanted them is no longer there.
const owner = Number(process.env.GUIDES_OWNER);

if (owner) {
  setInterval(() => {
    try {
      process.kill(owner, 0);
    } catch {
      process.exit(1);
    }
  }, 2000).unref();
}
