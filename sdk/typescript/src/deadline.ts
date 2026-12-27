/** One clock for the whole call, with its repeats, together with the signal of the caller. */
export function deadlineOf(timeoutMs: number, signal?: AbortSignal) {
  const controller = new AbortController();
  const endsAt = Date.now() + timeoutMs;
  let ended: 'timeout' | 'aborted' | undefined;
  const end = (why: 'timeout' | 'aborted') => {
    ended ??= why;
    controller.abort();
  };

  const onAbort = () => end('aborted');
  const timer = setTimeout(() => end('timeout'), timeoutMs);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });

  return {
    signal: controller.signal,
    /** Why it ended, if it did. */
    ended: () => ended,
    fits: (ms: number) => Date.now() + ms < endsAt,
    wait: (ms: number) =>
      new Promise<void>((resolve) => {
        const pause = setTimeout(resolve, ms);
        const stop = () => {
          clearTimeout(pause);
          resolve();
        };
        controller.signal.addEventListener('abort', stop, { once: true });
      }),
    /** A signal can live for as long as the program: nothing of this call stays in it. */
    stop: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}
