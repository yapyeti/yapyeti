// Names, times, sizes and what went wrong, in the words of the person who reads.
import { state, t } from './store.js';
import { LOCALES } from './texts.js';

const NBSP = '\u00a0';

const formats = new Map();
/** To make one takes longer than to use it a hundred times. */
function format(name, options) {
  const key = `${state.language} ${name}`;
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat(LOCALES[state.language], options));
  return formats.get(key);
}

export const dayOf = (time) => new Date(time).setHours(0, 0, 0, 0);
const daysAgo = (time) => Math.round((dayOf(Date.now()) - dayOf(time)) / 86_400_000);
const relative = new Map();
/** “Today” and “Yesterday”, as the language says them. */
function near(time) {
  const days = daysAgo(time);
  if (days !== 0 && days !== 1) return undefined;
  const { language } = state;
  if (!relative.has(language))
    relative.set(language, new Intl.RelativeTimeFormat(LOCALES[language], { numeric: 'auto' }));
  const text = relative.get(language).format(-days, 'day');
  return text[0].toUpperCase() + text.slice(1);
}
const isThisYear = (time) => new Date(time).getFullYear() === new Date().getFullYear();
const date = (time) =>
  isThisYear(time)
    ? format('date', { day: 'numeric', month: 'short' }).format(time)
    : format('year', { day: 'numeric', month: 'short', year: 'numeric' }).format(time);

export const hour = (time) => format('hour', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);
export const shortDate = (time) => (daysAgo(time) === 0 ? hour(time) : (near(time) ?? date(time)));
export const shortDay = (time) => format('date', { day: 'numeric', month: 'short' }).format(time);
/** The day and the hour, of what the team wrote. */
export const moment = (time) => `${near(time) ?? date(time)}, ${hour(time)}`;
export const longDay = (time) =>
  near(time) ??
  format(isThisYear(time) ? 'day' : 'dayOfYear', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(!isThisYear(time) && { year: 'numeric' }),
  }).format(time);

export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function size(bytes) {
  const number = (value, digits) => value.toLocaleString(LOCALES[state.language], { maximumFractionDigits: digits });
  if (bytes < 1_000_000) return `${number(Math.max(1, bytes / 1_000), 0)}${NBSP}KB`;
  return `${number(bytes / 1_000_000, 1)}${NBSP}MB`;
}

/** They turn the text around: with them, an address can look like another one. */
export const withoutTurns = (text) => text.replace(/[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g, '');

/** As it is read: `+1 555…` needs to know each country, so only the sign is added. */
export const numberOf = (number) => number && `+${number.replace(/^\+/, '')}`;
export const nameOf = (one) =>
  (one?.name && withoutTurns(one.name)) || numberOf(one?.number) || (one?.isGroup ? t().list.group : t().list.hidden);

export const wait = (seconds) =>
  seconds < 60 ? t().seconds(Math.max(1, Math.ceil(seconds))) : t().minutes(Math.ceil(seconds / 60));

/** What went wrong, by its code. `texts` are the ones of the place where it is told. */
export const problemText = (code, texts) => texts?.[code] ?? t().problems[code] ?? t().problems.failed;

/** What a message says in one line. */
export function summary({ type, text: raw }) {
  const text = raw && withoutTurns(raw);
  const types = t().type;
  if (type === 'reaction') return types.reaction(text);
  const name = Object.hasOwn(types, type) ? types[type] : types.unsupported;
  if (type === 'text') return text || name;
  return text && type !== 'deleted' ? `${name}: ${text}` : name;
}

/** The same as the service does, to find the same. */
export const plain = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
