const MAX_NAME = 100;
/** To clean a text costs more the longer it is, and a stranger can send any length. */
const MAX_READ = 1000;

/** Characters that are not seen, and the ones that turn the writing around. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/gu;

/**
 * A name that somebody chose for themselves on WhatsApp, or the title of an ad, to be written in a CRM: in one line,
 * without tags, and without the beginning that a spreadsheet takes for a formula when the contacts are exported. Nothing if there is no name left.
 * @param {unknown} pushName
 * @returns {string | undefined}
 */
export function cleanName(pushName) {
  if (typeof pushName !== 'string') return undefined;
  const name = pushName
    .slice(0, MAX_READ)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(UNSEEN, '')
    .trim()
    .replace(/^[=+\-@|%\s]+/, '');
  const short = [...name].slice(0, MAX_NAME).join('').trim();
  // Only digits is a number, not a name.
  return /\p{L}/u.test(short) ? short : undefined;
}
