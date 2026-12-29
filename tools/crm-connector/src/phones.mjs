/**
 * Phone numbers, as WhatsApp gives them (full, digits only) and as people write them in a CRM. To compare the ends is
 * not enough: two countries can share the last eight digits, and a conversation would end in the record of a stranger.
 */

const TWO_DIGIT_CODES = new Set(
  (
    '20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 ' +
    '90 91 92 93 94 95 98'
  ).split(' '),
);

/** The country code that a full number starts with. No code is the beginning of another. */
export function countryCodeOf(phone) {
  if (/^[17]/.test(phone)) return phone[0];
  const two = phone.slice(0, 2);
  return TWO_DIGIT_CODES.has(two) ? two : phone.slice(0, 3);
}

const nationalOf = (phone) => phone.slice(countryCodeOf(phone).length);

/**
 * The same phone in the ways that WhatsApp and people write it: Brazil with and without the ninth digit, Mexico with
 * and without the 1, and Argentina with and without the 9.
 */
export function variantsOf(phone) {
  const national = nationalOf(phone);
  const others = {
    55: () => {
      const [area, rest] = [national.slice(0, 2), national.slice(2)];
      if (rest.length === 9 && rest.startsWith('9')) return `55${area}${rest.slice(1)}`;
      return rest.length === 8 && /^[6-9]/.test(rest) ? `55${area}9${rest}` : undefined;
    },
    52: () => {
      if (national.length === 11 && national.startsWith('1')) return `52${national.slice(1)}`;
      return national.length === 10 ? `521${national}` : undefined;
    },
    54: () => {
      if (national.length === 11 && national.startsWith('9')) return `54${national.slice(1)}`;
      return national.length === 10 ? `549${national}` : undefined;
    },
  };
  const other = others[countryCodeOf(phone)]?.();
  return other ? [phone, other] : [phone];
}

/** What to look for in a CRM that searches without the country code. */
export const localNumbersOf = (phone) => variantsOf(phone).map(nationalOf);

/** A number that somebody wrote: its digits, and whether it says its country. */
function readNumber(written) {
  const main = String(written)
    .replace(/(?:ext\.?|extension|x|#)\s*\d+\s*$/i, '')
    // "+44 (0) 20…" says the 0 for whoever calls from inside.
    .replace(/\(0\)/g, '');
  const digits = main.replace(/\D/g, '');
  if (/^\s*\+/.test(main)) return { digits, isFull: true };
  if (digits.startsWith('00')) return { digits: digits.slice(2), isFull: true };
  return { digits, isFull: false };
}

/** The shortest number that says something by itself. */
const MIN_DIGITS = 6;
const SAME_END = 8;

/**
 * Whether what is written in the CRM is this phone. `possible` is for a person to decide.
 * @param {string | null | undefined} written
 * @param {string} phone
 * @param {string} [homeCode] The country of the numbers that do not say theirs.
 * @returns {'exact' | 'possible' | 'no'}
 */
export function compareNumber(written, phone, homeCode) {
  const { digits, isFull } = readNumber(written ?? '');
  if (digits.length < MIN_DIGITS) return 'no';
  const variants = variantsOf(phone);
  const isFromHere = countryCodeOf(phone) === homeCode;
  // Without the +, it can be a number of here that starts like the code of another country.
  if (variants.includes(digits)) return isFull || isFromHere || !homeCode ? 'exact' : 'possible';
  if (isFull) return 'no';

  // The 0 is for calls from inside, or part of the number: it depends on the country.
  const local = digits.replace(/^0+/, '');
  if (variants.map(nationalOf).some((one) => one === local || one === digits)) return isFromHere ? 'exact' : 'possible';
  return local.length >= MIN_DIGITS && phone.endsWith(local.slice(-SAME_END)) ? 'possible' : 'no';
}

/** `15550100001` of `15550100001@s.whatsapp.net`, or of its device `15550100001:3@…`. */
export function readAddress(address) {
  const [, user, server] = /^(\d{5,20})(?::\d+)?@([\w.]+)$/.exec(address ?? '') ?? [];
  if (server === 's.whatsapp.net' || server === 'c.us') return user === '0' ? {} : { phone: user };
  return server === 'lid' ? { lid: user } : {};
}
