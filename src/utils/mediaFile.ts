import type { MediaMessage, MediaType, SendMediaDto } from '@api/dto/sendMessage.dto';
import { isURL } from 'class-validator';
import mimeTypes from 'mime-types';

import { normalizeFileName } from './normalizeSendMessageOptions';

const UNKNOWN = 'application/octet-stream';

/** What `data:<type>;base64,` says, which is how a browser gives a file, and where the file starts. */
function dataUrl(media: unknown): { mimetype: string; start: number } | undefined {
  if (typeof media !== 'string' || !/^data:/i.test(media.slice(0, 5))) return undefined;
  const [, mimetype] = /^data:([^,]*);base64,/i.exec(media.slice(0, 300)) ?? [];
  return mimetype === undefined ? undefined : { mimetype, start: media.indexOf(',') + 1 };
}

/** A file in base64 without the `data:…;base64,` before it. Anything else, as it came. */
export function withoutDataUrl<T>(media: T): T {
  const found = dataUrl(media);
  return found ? ((media as string).slice(found.start) as T) : media;
}

/** The parser of forms reads the names as latin1, and almost every program sends them in UTF-8. */
export function uploadedName(name?: string): string | undefined {
  if (!name || [...name].some((letter) => letter.charCodeAt(0) > 0xff)) return name || undefined;
  const text = Buffer.from(name, 'latin1').toString('utf8');
  return text.includes('\ufffd') ? name : text;
}

/** The type of an extension. `undefined`, not `false`, when it has none that is known. */
export function typeOfName(name?: string): string | undefined {
  const type = name ? mimeTypes.lookup(name) : false;
  // How this list calls an MP4 video.
  return type === 'application/mp4' ? 'video/mp4' : type || undefined;
}

const USUAL_TYPE: Partial<Record<MediaType, string>> = { image: 'image/jpeg', video: 'video/mp4' };

/** The type of a photo, a video or an audio, unless it is an audio that nobody says what it is. */
export function typeOfMedia({
  mediatype,
  fileName,
  mimetype,
}: Pick<MediaMessage, 'mediatype' | 'fileName' | 'mimetype'>) {
  const byName = typeOfName(fileName);
  // The recording of a browser is a `.webm` or an `.mp4`, which by its name alone would be a video.
  if (mediatype === 'audio' && mimetype?.startsWith('audio/') && !byName?.startsWith('audio/')) return mimetype;
  return byName ?? mimetype ?? USUAL_TYPE[mediatype];
}

/** The photos and videos that WhatsApp documents, with their extension. */
const DOCUMENTED: Record<string, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
};

/** A name for a photo or a video that came without one. Its extension says the type that was given, if it is one of them. */
export function nameOfType({ mediatype, mimetype }: Pick<MediaMessage, 'mediatype' | 'mimetype'>): string {
  const usual = mediatype === 'image' ? 'png' : 'mp4';
  const isIts = mimetype?.startsWith(`${mediatype}/`);
  return `${mediatype}.${(isIts && DOCUMENTED[mimetype]) || usual}`;
}

/** The last part of the path of an address, without what goes after `?`. */
export function nameInUrl(url: string): string {
  const [name] = url.replace(/[?#].*$/s, '').match(/[^/]*$/);
  try {
    return decodeURIComponent(name).replace(/[/\\]/g, '_');
  } catch {
    return name;
  }
}

/**
 * The request to send a file, with the uploaded one inside. A document and an audio keep the name of the file, and
 * the type that came with it is used when the extension does not say it.
 */
export function withUpload(data: SendMediaDto, file?: any): SendMediaDto {
  const given = normalizeFileName({ ...data });
  const media: SendMediaDto = {
    ...given,
    fileName: given.fileName || undefined,
    mimetype: given.mimetype || dataUrl(given.media)?.mimetype || undefined,
    media: withoutDataUrl(given.media),
  };
  if (!file) return media;

  const keepsName = media.mediatype === 'document' || media.mediatype === 'audio';
  const type = file.mimetype === UNKNOWN ? undefined : file.mimetype;
  return {
    ...media,
    media: file.buffer.toString('base64'),
    fileName: media.fileName ?? (keepsName ? uploadedName(file.originalname) : undefined),
    mimetype: media.mimetype ?? type,
  };
}

/** An address that ends in `.php` says what makes the file, not what the file is. */
const isScript = (type?: string) => !!type?.includes('httpd-php');

/**
 * Name and type of a document. The extension of the name wins, or the one of the address. Without any, the type that
 * was given and, at last, the one that the server of the file answers.
 */
export async function describeDocument(
  { media, fileName, mimetype }: { media: string; fileName?: string; mimetype?: string },
  askType?: (url: string) => Promise<string | undefined>,
): Promise<{ fileName: string; mimetype: string }> {
  const isLink = isURL(media);
  const name = fileName || (isLink && nameInUrl(media)) || 'document';
  const found = fileName || name.includes('.') ? typeOfName(name) : undefined;
  if (fileName) return { fileName: name, mimetype: found ?? mimetype ?? UNKNOWN };
  if (found && !isScript(found)) return { fileName: name, mimetype: found };

  const given = mimetype === UNKNOWN ? undefined : mimetype;
  const type = given ?? ((isLink && (await askType?.(media))) || undefined);

  // Without its extension, a phone does not know how to open it.
  const extension = type && type !== UNKNOWN && mimeTypes.extension(type);
  if (!extension) return { fileName: name, mimetype: type ?? UNKNOWN };
  return { fileName: `${found ? name.replace(/\.[^.]*$/, '') : name}.${extension}`, mimetype: type };
}
