type Key = { remoteJid?: unknown; remoteJidAlt?: unknown; fromMe?: unknown };

/** What people put between the digits. No letters, no `@` and no digits of other alphabets. */
const WRITTEN = /^\+?[0-9 ().-]+$/;
/** With its country code, which never begins with 0. A group has 18 digits or more. */
const PHONE = /^[1-9]\d{6,14}$/;
const ADDRESS_OF_PHONE = /^([1-9]\d{6,14})@s\.whatsapp\.net$/;

/** The digits of a phone number, or nothing if it is not certainly one: a group, a LID, a list… */
export function phoneOf(written: string): string | undefined {
  if (!WRITTEN.test(written)) return undefined;
  const digits = written.replace(/\D/g, '');
  return PHONE.test(digits) ? digits : undefined;
}

export const isPerson = (address: string) => address.endsWith('@s.whatsapp.net') || address.endsWith('@lid');
export const addressOf = (phone: string) => `${phone}@s.whatsapp.net`;
export const phoneIn = (address: unknown) => ADDRESS_OF_PHONE.exec(String(address))?.[1];

/** Whose chat it is, by the address that WhatsApp gives. Nothing if it is a group, or if it is not known. */
export function personOf({ remoteJid, remoteJidAlt, fromMe }: Key): string | undefined {
  const phone = phoneIn(remoteJid);
  if (phone) return phone;
  // In a message of the account itself, the other address can be the one of the account.
  return !fromMe && String(remoteJid).endsWith('@lid') ? phoneIn(remoteJidAlt) : undefined;
}

export const lastDigits = (phone: string) => `…${[...phone].slice(-4).join('')}`;

const NO_DIGITS = /[^\p{N}]/gu;
/**
 * The signs go out first: with thousands of loose accents, which anybody can send, normalizing them takes seconds. And
 * again after it, because ⒈ brings a point.
 */
const digitsIn = (text: string) => text.replace(NO_DIGITS, '').normalize('NFKC').replace(NO_DIGITS, '');

/**
 * Between two lines of a price list or a timetable: after an amount, or before an amount or an hour. Any other line break
 * can be in the middle of a number.
 */
const LINE_OF_A_LIST =
  /(?<=[\p{Sc}%][^\p{L}\p{N}\n]*)\n|\n(?=[^\p{L}\p{N}\n]*(?:[\p{Sc}%]|\p{N}{1,2}:\p{N}{2}(?![\p{N}:])))/u;

/**
 * Also the ones that somebody wrote inside a text: seven digits or more without a letter between them, whatever signs
 * they have there. Digits are the ones of any alphabet, the emojis, ¹, and ㉞, which is two. An amount or a date can go
 * with them, and a number in words, or with a letter between its digits, stays.
 */
export const hideNumbers = (text: string) =>
  text
    .split(LINE_OF_A_LIST)
    .map((part) =>
      part.replace(/\+?\p{N}(?:[^\p{L}\p{N}]*\p{N})*[\ufe0f\u20e3]*/gu, (written) => {
        const digits = digitsIn(written);
        return [...digits].length < 7 ? written : lastDigits(digits);
      }),
    )
    .join('\n');
