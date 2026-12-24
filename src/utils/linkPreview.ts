import { Logger } from '@config/logger.config';
import type { Agents } from '@utils/outboundHttp';
import { type LinkPreview, previewOfTags } from '@utils/previewOfTags';
import { publicGet } from '@utils/publicGet';
import type { AxiosRequestConfig } from 'axios';
import { prepareWAMessageMedia, type WAMediaUploadFunction, type WAUrlInfo } from 'baileys';
import { Readable } from 'stream';

const TIMEOUT_MS = 3000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_TAGS = 200;
// The parser takes far longer than the size of a tag grows: one of 1 MB holds the whole server for a minute.
const MAX_TAG_LENGTH = 4096;
const PREVIEW_TAGS = /<meta\b(?:"[^"]*"|'[^']*'|[^"'<>])*>|<title\b[^<>]*>[^<]*<\/title>/gi;

/** Where a page without the picture of a preview has another one. */
const PICTURE_TAGS = /<(?:link|img)\b(?:"[^"]*"|'[^']*'|[^"'<>])*>/gi;
const MAX_PICTURES = 20;
const PICTURE_META = /\b(?:property|name)\s*=\s*["']?og:image/i;

const logger = new Logger('LinkPreview');

function get<T>(url: string, config: AxiosRequestConfig, proxy: Agents | undefined, maxRedirects: number) {
  const limits = { timeout: TIMEOUT_MS, signal: AbortSignal.timeout(TIMEOUT_MS) };
  return publicGet<T>(url, { ...config, ...limits }, proxy, maxRedirects);
}

async function readStart(page: Readable, contentType: string): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;

  // Leaving the loop closes the download.
  for await (const chunk of page) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_PAGE_BYTES) break;
  }

  const start = Buffer.concat(chunks);
  const charset = /charset=\s*"?([\w-]{1,40})/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(start);
  } catch {
    return start.toString();
  }
}

function previewTags(page: string, withPictures: boolean, withMetaPicture = true): string {
  const tags = (expression: RegExp, max: number, isUseful?: (tag: string) => boolean) =>
    ((page.match(expression) ?? []) as string[])
      .filter((tag) => tag.length <= MAX_TAG_LENGTH && (!isUseful || isUseful(tag)))
      .slice(0, max);

  const pictures = withPictures
    ? tags(PICTURE_TAGS, MAX_PICTURES, (tag) => /^<img/i.test(tag) || /image_src/i.test(tag))
    : [];
  const texts = tags(PREVIEW_TAGS, MAX_TAGS, (tag) => withMetaPicture || !PICTURE_META.test(tag));
  return [...texts, ...pictures].join('');
}

/**
 * Of the page, only its start is read, and only the tags a preview uses are looked at. That is done in the thread of
 * the server, where no deadline can stop it: whatever reads them has to cost in proportion to their size.
 */
export async function fetchLinkPreview(
  url: string,
  proxy?: Agents,
  { maxRedirects = 0, userAgent = 'googlebot' as string | false, anyPicture = false } = {}, // prevents login pages
): Promise<LinkPreview> {
  const config: AxiosRequestConfig = { responseType: 'stream', headers: { 'user-agent': userAgent } };
  const { response, finalUrl } = await get<Readable>(url, config, proxy, maxRedirects);
  const contentType = String(response.headers['content-type'] ?? 'text/html');
  const page = await readStart(response.data, contentType);

  const preview = (withPictures: boolean, withMetaPicture = true) =>
    previewOfTags(previewTags(page, withPictures, withMetaPicture), finalUrl, contentType, anyPicture);

  try {
    return preview(anyPicture);
  } catch {
    // The address of a picture is not valid: the text is still good.
    return preview(false, false);
  }
}

/**
 * The preview that Baileys adds to a text. Its own one gives the whole page to the parser, reads a picture of any
 * size and does not go through the proxy of the instance.
 */
export async function fetchUrlInfo(
  url: string,
  upload: WAMediaUploadFunction,
  proxy?: Agents,
): Promise<WAUrlInfo | undefined> {
  const preview = await fetchLinkPreview(url, proxy, { maxRedirects: 5, userAgent: false, anyPicture: true });
  if (!preview?.title) return undefined;

  const { title, description, images: [image] = [] } = preview;
  const info: WAUrlInfo = {
    'canonical-url': url,
    'matched-text': url,
    title,
    description,
    originalThumbnailUrl: image,
  };
  if (!image) return info;

  try {
    const config: AxiosRequestConfig = { responseType: 'arraybuffer', maxContentLength: MAX_IMAGE_BYTES };
    const { data } = (await get<ArrayBuffer>(image, config, proxy, 5)).response;
    const { imageMessage } = await prepareWAMessageMedia(
      { image: Buffer.from(data) },
      { upload, mediaTypeOverride: 'thumbnail-link' },
    );
    if (imageMessage?.jpegThumbnail) info.jpegThumbnail = Buffer.from(imageMessage.jpegThumbnail);
    info.highQualityThumbnail = imageMessage ?? undefined;
  } catch (error) {
    // Without its picture, the preview is still good.
    logger.debug(`The picture of a preview was left out: ${error?.code ?? error?.name} ${error?.message}`);
  }
  return info;
}
