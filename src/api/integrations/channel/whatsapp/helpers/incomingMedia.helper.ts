import type { Boom } from '@hapi/boom';
import { answeredInTime } from '@utils/answeredInTime';
import {
  downloadContentFromMessage,
  downloadMediaMessage,
  extractMessageContent,
  getContentType,
  getHttpStream,
  isWhatsAppMediaHost,
  WAMessage,
} from 'baileys';
import type { Agent } from 'http';
import type { Agent as HttpsAgent } from 'https';
import P from 'pino';
import type { Readable } from 'stream';

/** The file is not worth another attempt: it would be read, or waited for, all over again. */
export class MediaRefusedError extends Error {}

const NOT_SENT_AGAIN = 'The phone did not send the file again in time';

export type MediaLimits = {
  maxBytes: number;
  /** Without any data. */
  idleMs: number;
  /** In all, plus what the bytes that have come take at the slowest accepted speed. */
  totalMs: number;
  bytesPerMs: number;
  /** Until a proxy starts to give the file. The messages that come behind wait for it. */
  openMs: number;
  reuploadMs: number;
};

/** `MEDIA_MAX_MB` is the largest file that is kept in memory. A phone that does not answer must not hold the others. */
export function mediaLimits(): MediaLimits {
  const megabytes = Number(process.env.MEDIA_MAX_MB);
  return {
    maxBytes: (megabytes > 0 ? megabytes : 200) * 1024 * 1024,
    idleMs: 30_000,
    totalMs: 5 * 60_000,
    bytesPerMs: 200,
    openMs: 15_000,
    reuploadMs: 30_000,
  };
}

/** A `fileLength` can come as a number, a Long, a text, or a Long that went through JSON. */
function declaredBytes(length: any): number {
  if (length && typeof length === 'object' && 'low' in length) {
    return (length.high >>> 0) * 2 ** 32 + (length.low >>> 0);
  }
  return Number(length) || 0;
}

function assertSize(bytes: number, { maxBytes }: MediaLimits) {
  if (bytes > maxBytes) throw new MediaRefusedError(`The file is larger than ${maxBytes / 1024 / 1024} MB`);
}

type Open = (signal: AbortSignal, unhurried: <T>(wait: Promise<T>) => Promise<T>) => Promise<Readable | Buffer>;

/**
 * Reads the file that `open` starts to download. The size declared by the sender is not enough: the bytes count.
 * What `open` waits for through `unhurried` does not count as time of the proxy.
 */
async function readWithin(open: Open, limits: MediaLimits, agent?: Agent) {
  const controller = new AbortController();
  let stream: Readable | undefined;
  let refuse: (error: Error) => void;
  const refused = new Promise<never>((_, reject) => (refuse = reject));
  const giveUp = () => refuse(new MediaRefusedError('The file did not arrive in time'));

  const started = Date.now();
  let bytes = 0;
  // A large file on a slow line can take longer, as long as it goes on coming.
  const checkTotal = () => {
    const left = limits.totalMs + bytes / limits.bytesPerMs - (Date.now() - started);
    if (left < 1) giveUp();
    else total = setTimeout(checkTotal, left);
  };
  let total = setTimeout(checkTotal, limits.totalMs);
  let idle: NodeJS.Timeout;
  let opening: NodeJS.Timeout;
  // One that opens the tunnel can still say nothing, and its own limit ends there.
  const hurry = () => {
    if (agent && !controller.signal.aborted) opening = setTimeout(giveUp, limits.openMs);
  };
  const unhurried = <T>(wait: Promise<T>) => {
    clearTimeout(opening);
    return wait.finally(hurry);
  };
  const read = async () => {
    hurry();
    const opened = await open(controller.signal, unhurried);
    clearTimeout(opening);
    if (Buffer.isBuffer(opened)) {
      assertSize(opened.length, limits);
      return opened;
    }
    stream = opened;
    // Gave up while it was opening.
    if (controller.signal.aborted) stream.on('error', () => undefined).destroy();

    const chunks: Buffer[] = [];
    idle = setTimeout(giveUp, limits.idleMs);
    for await (const chunk of stream) {
      idle.refresh();
      bytes += chunk.length;
      assertSize(bytes, limits);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  };

  try {
    return await Promise.race([read(), refused]);
  } finally {
    clearTimeout(total);
    clearTimeout(idle);
    controller.abort();
    clearTimeout(opening);
    stream?.on('error', () => undefined).destroy();
  }
}

const withoutPaths = (text: string) =>
  text.replace(/https?:\/\/[^\s"'<>]+/g, (url) => (URL.canParse(url) ? new URL(url).origin : 'its address'));

/**
 * The error of Baileys has the whole address of the file, and goes to the log and to whoever asked: the server and the
 * status are enough. To Baileys, a proxy that does not let a file through is a server that refuses it: it is said too.
 */
async function explained<T>(agent: Agent | undefined, download: Promise<T>): Promise<T> {
  return download.catch((error) => {
    if (!(error instanceof Error)) throw error;
    const { message, stack } = error;
    const { data, output } = error as Partial<Boom>;
    const reason = withoutPaths(message);
    // Any other error of Baileys, such as the one of a phone that does not send it again, is not of the server.
    const status = /^Failed to fetch/.test(message) && output?.statusCode;
    if (!status) error.message = reason;
    else error.message = agent ? `HTTP ${status} through the proxy: ${reason}` : `${reason}: HTTP ${status}`;
    // The log keeps the trace, which was written with the first message.
    if (stack) error.stack = withoutPaths(stack).replace(reason, () => error.message);
    if (output?.payload) output.payload.message = error.message;
    if (data?.url) Object.assign(error, { data: { status } });
    throw error;
  });
}

/** Baileys only uses it for `https.request`, which takes the agent of a proxy. */
const through = (agent?: Agent) => agent && { agent: agent as HttpsAgent };

/** The file of a message, in memory. With the agent of a proxy, it comes through it. */
export async function downloadMessageMedia(
  message: Pick<WAMessage, 'key' | 'message'>,
  reuploadRequest: (message: WAMessage) => Promise<WAMessage>,
  limits = mediaLimits(),
  agent?: Agent,
): Promise<Buffer> {
  const content = extractMessageContent(message.message);
  assertSize(declaredBytes((content?.[getContentType(content)] as any)?.fileLength), limits);

  const download = readWithin(
    (signal, unhurried) =>
      downloadMediaMessage(
        message as WAMessage,
        'stream',
        { options: { signal }, ...through(agent) },
        {
          logger: P({ level: 'error' }) as any,
          reuploadRequest: (expired) =>
            unhurried(answeredInTime(reuploadRequest(expired), limits.reuploadMs, NOT_SENT_AGAIN)).catch((error) => {
              throw error?.message === NOT_SENT_AGAIN ? new MediaRefusedError(NOT_SENT_AGAIN) : error;
            }),
        },
      ) as Promise<Readable>,
    limits,
    agent,
  );
  return explained(agent, download);
}

/** The same, straight from its address: for a message whose content Baileys does not recognise. */
export function downloadMediaContent(
  file: Parameters<typeof downloadContentFromMessage>[0],
  type: Parameters<typeof downloadContentFromMessage>[1],
  limits = mediaLimits(),
  agent?: Agent,
): Promise<Buffer> {
  const download = readWithin(
    (signal) => downloadContentFromMessage(file, type, { options: { signal }, ...through(agent) }),
    limits,
    agent,
  );
  return explained(agent, download);
}

/** The address of a stored photo or video, when it is one of the media servers of WhatsApp. */
export function storedMediaUrl(media?: { url?: unknown } | null): string | undefined {
  if (typeof media?.url !== 'string' || !URL.canParse(media.url)) return undefined;
  const { protocol, hostname, port, username, password, href } = new URL(media.url);
  if (protocol !== 'https:' || port || username || password || !isWhatsAppMediaHost(hostname)) return undefined;
  // As it was read here.
  return href;
}

/** The file as it is in the media servers, by an address that `storedMediaUrl` gave. */
export function downloadStoredMedia(url: string, limits = mediaLimits(), agent?: Agent): Promise<Buffer> {
  const isAllowedRedirect = (next: URL) => !!storedMediaUrl({ url: next.href });
  const open: Open = (signal) => getHttpStream(url, { signal, isAllowedRedirect, ...through(agent) });
  return explained(agent, readWithin(open, limits, agent));
}
