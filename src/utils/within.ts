/** Redis keeps what it is asked while it is not there, and answers when it is back: a logout cannot wait for that. */
export const REDIS_ANSWER_MS = 5000;

/** Ends with the work and what it gives, or with nothing after this time. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout;
  const enough = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  try {
    return await Promise.race([work, enough]);
  } finally {
    clearTimeout(timer);
  }
}
