import { BadRequestException } from '@exceptions';
import { withoutDataUrl } from '@utils/mediaFile';
import { assertPublicMediaUrl, publicHttpAgents } from '@utils/outboundAddress';
import axios from 'axios';
import type { AnyMessageContent } from 'baileys';
import { isBase64, isURL } from 'class-validator';
import sharp from 'sharp';

const MB = 1024 * 1024;
const MAX_FILE_BYTES = 64 * MB;
/** Every file of an album is in memory at once, and running out of it would stop all the instances. */
const MAX_TOTAL_BYTES = 128 * MB;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_IMAGE_PIXELS = 100_000_000;

export type PhotoOrVideo = { mediatype: 'image' | 'video'; media: string; caption?: string; mimetype?: string };

/**
 * Downloads or decodes photos and videos, and checks them all before any is sent. The urls never reach
 * Baileys, which would open any address or file.
 */
export async function mediaContents(medias: PhotoOrVideo[]): Promise<AnyMessageContent[]> {
  const contents: AnyMessageContent[] = [];
  let available = MAX_TOTAL_BYTES;
  for (const { mediatype, media, caption, mimetype } of medias) {
    const bytes = await readMedia(media, Math.min(available, MAX_FILE_BYTES));
    const content = mediatype === 'image' ? await toJpeg(bytes) : assertVideo(bytes);
    available -= content.length;
    contents.push(
      mediatype === 'image'
        ? { image: content, caption, mimetype: 'image/jpeg' }
        : { video: content, caption, mimetype: mimetype ?? 'video/mp4' },
    );
  }
  return contents;
}

async function toJpeg(bytes: Buffer): Promise<Buffer> {
  try {
    return await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).rotate().jpeg().toBuffer();
  } catch {
    throw new BadRequestException('The media is not an image that can be read');
  }
}

/** MP4, MOV and 3GP start with an `ftyp` box; a web page answered instead of the video does not. */
function assertVideo(bytes: Buffer): Buffer {
  if (bytes.toString('latin1', 4, 8) !== 'ftyp') throw new BadRequestException('The media is not an MP4 video');
  return bytes;
}

async function readMedia(given: string, maxBytes: number): Promise<Buffer> {
  const media = withoutDataUrl(given);
  if (isBase64(media)) {
    const bytes = Buffer.from(media, 'base64');
    if (bytes.length > maxBytes) throw new BadRequestException('The media is too big');
    return bytes;
  }
  if (!isURL(media, { require_tld: false, require_protocol: true, protocols: ['http', 'https'] })) {
    throw new BadRequestException('Owned media must be a url or base64');
  }

  await assertPublicMediaUrl(media);
  try {
    const { data } = await axios.get(media, {
      responseType: 'arraybuffer',
      maxContentLength: maxBytes,
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      ...publicHttpAgents(),
    });
    return Buffer.from(data);
  } catch (error) {
    const reason = error?.response?.status ? `HTTP ${error.response.status}` : (error?.code ?? 'no answer');
    throw new BadRequestException(`The media could not be downloaded, or is too big: ${reason}`);
  }
}
