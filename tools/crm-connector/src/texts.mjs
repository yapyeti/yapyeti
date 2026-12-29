/**
 * What a person reads in the CRM, as plain text. Each adapter writes it in the way of its CRM, and has to escape it:
 * the messages are of strangers. All the words are here, to have them in another language in one place.
 */

const OUTCOMES = {
  answered: 'Answered',
  elsewhere: 'Answered on another phone',
  missed: 'Not answered',
  rejected: 'Declined',
  failed: 'Failed',
  unknown: 'It is not known how it ended',
};

/** @param {string} timeZone */
export function clockOf(timeZone) {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  return { day: (at) => day.format(at), hour: (at) => hour.format(at), timeZone };
}

const span = ({ startedAt, endedAt }, clock) => {
  const isSameDay = clock.day(startedAt) === clock.day(endedAt);
  const until = isSameDay ? clock.hour(endedAt) : `${clock.day(endedAt)}, ${clock.hour(endedAt)}`;
  return `${clock.day(startedAt)}, ${clock.hour(startedAt)} to ${until} (${clock.timeZone})`;
};

const lasted = (ms) => {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
};

/** The reference goes last, alone: it is what an adapter looks for, and nobody can write it from WhatsApp there. */
export const referenceLine = (ref) => `Ref. ${ref}`;

/** @param {import('./contract.mjs').Ad} ad */
const adLine = ({ title, id, clickId }) => {
  const details = [id && `ad ${id}`, clickId && `ctwaClid ${clickId}`].filter(Boolean).join(', ');
  return `From an ad${title ? `: ${title}` : ''}${details ? ` (${details})` : ''}`;
};

/**
 * A message of several lines cannot pass for several messages, nor what they say for what we say: the arrow is what
 * tells them apart, because somebody can be called `Us`.
 */
function messageLines({ at, fromMe, text }, name, clock) {
  const [first, ...others] = text.split(/\r\n|[\r\n\u2028\u2029\v\f]/);
  return [`${clock.hour(at)} ${fromMe ? '→ Us' : `← ${name}`}: ${first}`, ...others.map((line) => `↳ ${line}`)];
}

/**
 * @param {{ ref: string, name?: string, startedAt: number, endedAt: number, received: number, sent: number,
 *   ad?: import('./contract.mjs').Ad, messages?: Array<{ at: number, fromMe: boolean, text: string }> }} conversation
 * @param {ReturnType<typeof clockOf>} clock
 */
export function conversationText({ ref, name, messages, ad, ...rest }, clock) {
  const lines = [span(rest, clock), `${rest.received} received, ${rest.sent} sent`];
  if (ad) lines.push(adLine(ad));
  if (messages) lines.push('', ...messages.flatMap((message) => messageLines(message, name ?? 'Them', clock)));
  return { title: 'WhatsApp conversation', lines: [...lines, '', referenceLine(ref)] };
}

/** @param {any} call @param {ReturnType<typeof clockOf>} clock */
export function callText({ ref, direction, outcome, startedAt, durationMs }, clock) {
  const title = `WhatsApp call, ${direction}`;
  const isTimed = outcome === 'answered' && durationMs !== undefined;
  const lines = [
    `${clock.day(startedAt)}, ${clock.hour(startedAt)} (${clock.timeZone})`,
    `${OUTCOMES[outcome]}${isTimed ? `, ${lasted(durationMs)}` : ''}`,
  ];
  return { title, lines: [...lines, '', referenceLine(ref)] };
}
