import { publicHttpAgents } from '@utils/publicHttpAgents';
import type { AxiosRequestConfig } from 'axios';
import type { Agent } from 'http';
import { Readable } from 'stream';

const MB = 1024 * 1024;
const MINUTE = 60_000;
/** The longest that a timer of Node can wait. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The agents that a request goes through: the ones of a proxy, or the ones that only reach public addresses. */
export type Agents = { httpAgent?: Agent; httpsAgent?: Agent };

/** The largest file that can be sent, uploaded or downloaded by its address. */
export function mediaMaxBytes(): number {
  const megabytes = Number(process.env.MEDIA_MAX_MB);
  return (megabytes > 0 ? megabytes : 200) * MB;
}

/**
 * What every request to an address written by a user has. Each request needs its own: the time runs from here.
 * `timeout` is for a server that stops talking, and the signal for one that never ends.
 */
function limits(maxBytes: number, idleMs: number, totalMs: number, agents: Agents): AxiosRequestConfig {
  return { maxContentLength: maxBytes, timeout: idleMs, signal: AbortSignal.timeout(totalMs), ...agents };
}

/** A bot can think for minutes, and answers with text. */
export const botRequest = () => limits(10 * MB, 10 * MINUTE, 10 * MINUTE, publicHttpAgents());

/** A short list or page. */
export const textRequest = () => limits(MB, MINUTE / 2, MINUTE / 2, publicHttpAgents());

/** A slower download is not waited for to its end: 2 Mbit/s. */
const MEDIA_BYTES_PER_SECOND = 256 * 1024;

/** The largest file fits at that speed, whatever MEDIA_MAX_MB says. A server can take a while to make the file. */
export const mediaRequest = (agents: Agents = publicHttpAgents()) => {
  const maxBytes = mediaMaxBytes();
  const totalMs = Math.max(5 * MINUTE, (maxBytes / MEDIA_BYTES_PER_SECOND) * 1000);
  return limits(maxBytes, 2 * MINUTE, Math.min(totalMs, MAX_TIMER_MS), agents);
};

/** For an answer that nobody reads. A short one is read to its end, so the connection can be used again. */
export function discardBody(body: unknown): void {
  if (!(body instanceof Readable)) return;

  let left = 64 * 1024;
  const timer = setTimeout(() => body.destroy(), 5000);
  body
    .on('error', () => undefined)
    .on('close', () => clearTimeout(timer))
    .on('data', (chunk: Buffer) => {
      left -= chunk.length;
      if (left < 0) body.destroy();
    });
}
