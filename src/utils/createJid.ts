// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
// Check if the number is MX or AR
function formatMXOrARNumber(jid: string): string {
  const countryCode = jid.substring(0, 2);

  if (Number(countryCode) === 52 || Number(countryCode) === 54) {
    if (jid.length === 13) {
      const number = countryCode + jid.substring(3);
      return number;
    }

    return jid;
  }
  return jid;
}

// Check if the number is br
function formatBRNumber(jid: string) {
  const regexp = new RegExp(/^(\d{2})(\d{2})\d{1}(\d{8})$/);
  if (regexp.test(jid)) {
    const match = regexp.exec(jid);
    if (match && match[1] === '55') {
      const joker = Number.parseInt(match[3][0]);
      const ddd = Number.parseInt(match[2]);
      if (joker < 7 || ddd < 31) {
        return match[0];
      }
      return match[1] + match[2] + match[3];
    }
    return jid;
  } else {
    return jid;
  }
}

const PERSON_JID = /^\d+@(s\.whatsapp\.net|lid)$/;

/** A single complete address of a person, by phone number or by LID. */
export function isPersonJid(jid: string): boolean {
  return PERSON_JID.test(jid);
}

/** The digit that some countries write or leave out. Ref: https://faq.whatsapp.com/1294841057948784 */
const OPTIONAL_DIGIT: Record<string, { at: number; digit: string }> = {
  '52': { at: 2, digit: '1' },
  '54': { at: 2, digit: '9' },
  '55': { at: 4, digit: '9' },
};

/** The same phone number with its optional digit added or removed, for the countries that have one. */
export function otherWriting(jid: string): string | undefined {
  const [number, server] = jid.split('@');
  const optional = OPTIONAL_DIGIT[number.slice(0, 2)];
  if (!optional || server !== 's.whatsapp.net') return undefined;

  const start = number.slice(0, optional.at);
  const rest = number.slice(optional.at);
  if (number.length === 12) return `${start}${optional.digit}${rest}@${server}`;
  if (number.length === 13 && rest.startsWith(optional.digit)) return `${start}${rest.slice(1)}@${server}`;
  return undefined;
}

/**
 * In Brazil, eight digits that start like a landline are not a mobile written without its 9: with and without it,
 * they can be the numbers of two people.
 */
const BRAZILIAN_LANDLINE = /^55\d{2}9?[2-5]\d{7}@/;

export function mayBeTwoPeople(jid: string): boolean {
  return BRAZILIAN_LANDLINE.test(jid);
}

export function createJid(number: string): string {
  number = number.replace(/:\d+/, '');

  if (
    number.includes('@g.us') ||
    number.includes('@s.whatsapp.net') ||
    number.includes('@lid') ||
    number.includes('@newsletter')
  ) {
    return number;
  }

  if (number.includes('@broadcast')) {
    return number;
  }

  number = number
    ?.replace(/\s/g, '')
    .replace(/\+/g, '')
    .replace(/\(/g, '')
    .replace(/\)/g, '')
    .split(':')[0]
    .split('@')[0];

  if (number.includes('-') && number.length >= 24) {
    number = number.replace(/[^\d-]/g, '');
    return `${number}@g.us`;
  }

  number = number.replace(/\D/g, '');

  if (number.length >= 18) {
    number = number.replace(/[^\d-]/g, '');
    return `${number}@g.us`;
  }

  number = formatMXOrARNumber(number);

  number = formatBRNumber(number);

  return `${number}@s.whatsapp.net`;
}
