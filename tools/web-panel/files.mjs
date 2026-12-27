// The files of the messages. Who sends one chooses its name and what it says that it is, so what decides is its content.

export const MAX_FILE_BYTES = 20 * 1_048_576;

/** Inside a text of JSON the quotes have a `\\` before, so this is only where the file starts. */
const START = '"base64":"';
const QUOTE = 0x22;
/** What each letter of base64 is worth. What is not one of them has 64. */
const WORTH = new Uint8Array(256).fill(64);
for (const [worth, letter] of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].entries())
  WORTH[letter.charCodeAt(0)] = worth;

/**
 * The file that comes in an answer of YapYeti, read while it arrives: whole, as a text of JSON, it would be five times in the
 * memory. It is read letter by letter because a text for each piece would also be left there until the memory is swept.
 * Nothing if there is none, and `RangeError` if it has more than `maxBytes`.
 *
 * @param {AsyncIterable<Uint8Array>} answer
 */
export async function fileIn(answer, maxBytes) {
  const bytes = Buffer.allocUnsafe(maxBytes);
  let [size, before, head] = [0, 0, ''];
  let [isInside, isWhole] = [false, false];
  let [bits, letters] = [0, 0];
  for await (const chunk of answer) {
    if (isWhole) continue;
    let at = 0;
    if (!isInside) {
      const text = head + Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('latin1');
      const start = text.indexOf(START);
      isInside = start >= 0;
      if (!isInside) {
        if ((before += chunk.length) > maxBytes) throw new RangeError('too large');
        head = text.slice(1 - START.length);
        continue;
      }
      at = start + START.length - head.length;
    }
    for (; at < chunk.length && !isWhole; at++) {
      const worth = WORTH[chunk[at]];
      if (worth === 64) isWhole = chunk[at] === QUOTE;
      else {
        // Four letters are three bytes: each one after the first ends a byte.
        bits = ((bits << 6) | worth) & 0xffff;
        if (letters++ % 4 === 0) continue;
        if (size === maxBytes) throw new RangeError('too large');
        bytes[size++] = bits >> (6 - 2 * ((letters - 1) % 4));
      }
    }
  }
  return isWhole ? bytes.subarray(0, size) : undefined;
}

const has = (bytes, at, text) => bytes.subarray(at, at + text.length).equals(Buffer.from(text, 'latin1'));
/** What a page can show: photos and sounds, which cannot carry a program. No SVG, no HTML, no PDF. */
const SHOWN = [
  ['image/jpeg', (bytes) => has(bytes, 0, '\xff\xd8\xff')],
  ['image/png', (bytes) => has(bytes, 0, '\x89PNG\r\n\x1a\n')],
  ['image/webp', (bytes) => has(bytes, 0, 'RIFF') && has(bytes, 8, 'WEBP')],
  ['audio/ogg', (bytes) => has(bytes, 0, 'OggS')],
  ['audio/mp4', (bytes) => has(bytes, 4, 'ftyp')],
  ['audio/mpeg', (bytes) => has(bytes, 0, 'ID3') || (bytes[0] === 0xff && [0xfb, 0xf3, 0xf2, 0xfa].includes(bytes[1]))],
  ['audio/aac', (bytes) => bytes[0] === 0xff && [0xf1, 0xf9].includes(bytes[1])],
  ['audio/amr', (bytes) => has(bytes, 0, '#!AMR')],
  ['audio/wav', (bytes) => has(bytes, 0, 'RIFF') && has(bytes, 8, 'WAVE')],
];
const KIND_OF = { photo: 'image/', sticker: 'image/', voice: 'audio/', audio: 'audio/' };

/** Whether the page can ask to see it. The content still has to agree. */
export const canShow = (type) => type in KIND_OF;

/** The type to show it with, or nothing if it is not what the message says. */
export function shownAs(type, bytes) {
  const found = SHOWN.find(([, isIt]) => isIt(bytes))?.[0];
  return found?.startsWith(KIND_OF[type]) ? found : undefined;
}

/** `filename` for the browsers that do not read the other one. */
export function dispositionOf(name, isShown) {
  const safe = (name ?? '').replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').replace(/^\.+/, '_') || 'file';
  const plain = safe.replace(/[^\x20-\x7e]|%/g, '_');
  const encoded = encodeURIComponent(safe.toWellFormed()).replace(
    /['()*]/g,
    (one) => `%${one.charCodeAt(0).toString(16)}`,
  );
  return `${isShown ? 'inline' : 'attachment'}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
