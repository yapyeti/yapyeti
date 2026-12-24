const NOTICE_TIMEOUT_MS = 10_000;
const MAX_NOTICE_ANSWER_BYTES = 1024 * 1024;

/** For the notices to a customer's own address. The signal also ends an answer that never stops coming. */
export const noticeLimits = () => ({
  signal: AbortSignal.timeout(NOTICE_TIMEOUT_MS),
  maxContentLength: MAX_NOTICE_ANSWER_BYTES,
});

// The biggest file that the Cloud API takes is a document of 100 MB.
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const MEDIA_TIMEOUT_MS = 120_000;

/** For the question of where a file is, which comes before its download. */
export const mediaQuery = () => ({ signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS) });

/** Every file is read into the memory that all the instances share. */
export const mediaDownload = () => ({
  responseType: 'arraybuffer' as const,
  maxContentLength: MAX_MEDIA_BYTES,
  signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
});

/** The identifier of a media file, as the channels send it. */
export function mediaId(id: unknown): string {
  if (typeof id !== 'string' || !/^[\w=-]+(\.[\w=-]+)*$/.test(id)) throw new Error('The media identifier is not valid');
  return id;
}
