import { Boom } from '@hapi/boom';

/**
 * Stops waiting for an answer, not the request itself: Baileys gives each of its requests a whole minute. A change
 * may still have been applied, so the error is one of those that carry `outcomeUnknown`.
 */
export async function answeredInTime<T>(
  answer: Promise<T>,
  timeoutMs: number,
  reason = 'WhatsApp did not answer in time',
): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    const error = new Boom(reason, { statusCode: 408 });
    timer = setTimeout(() => reject(error), timeoutMs);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}
