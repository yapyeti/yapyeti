import { YapYetiError } from './errors.js';

const isLocal = (hostname: string) =>
  hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);

export function checkedUrl(url: unknown, allowHttp: boolean): string {
  if (typeof url !== 'string' || !URL.canParse(url)) {
    throw new YapYetiError('`url` has to be the address of the server, such as https://whatsapp.example.com');
  }
  const { protocol, hostname, username, password, search, hash, origin, pathname } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') throw new YapYetiError('`url` has to begin with https://');
  if (username || password || search || hash) {
    throw new YapYetiError('`url` cannot have a user, a password, `?` or `#`: only the address of the server');
  }
  if (protocol === 'http:' && !isLocal(hostname) && !allowHttp) {
    throw new YapYetiError(
      '`url` is http and is not this computer: the key and the messages would travel without encryption. ' +
        'Use https, or `allowHttp: true` if the network is yours',
    );
  }
  return origin + pathname.replace(/\/+$/, '');
}

/** The error of `fetch` for a key that does not fit in a header has the key inside, so it is checked before. */
export function checkedKey(key: unknown): string {
  if (typeof key !== 'string' || !key) throw new YapYetiError('`apiKey` is missing');
  if (!/^[\x20-\x7e]+$/.test(key) || key !== key.trim()) {
    throw new YapYetiError('`apiKey` has a space or a line break around it, or characters that a key cannot have');
  }
  return key;
}

/** One part of the path. To encode it is not enough: `..` goes up all the same, and some proxies decode `%2F`. */
export function checkedPart(name: string, value: unknown): string {
  if (typeof value !== 'string' || !value) throw new YapYetiError(`\`${name}\` has to be a text, and not an empty one`);
  if (value === '.' || value === '..' || /[/\\\p{Cc}\p{Cs}]/u.test(value)) {
    throw new YapYetiError(`\`${name}\` cannot be \`.\` or \`..\`, nor have slashes or control characters`);
  }
  return encodeURIComponent(value);
}

/** The longest that a timer of JavaScript can wait. With more, it does not wait at all. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** With `NaN`, which is what a variable that is missing leaves, there would be no limit. */
export function checkedLimit(name: string, value: number, most = Infinity): number {
  if (typeof value === 'number' && value >= 1 && value <= most) return value;
  throw new YapYetiError(`\`${name}\` has to be a number, from 1${most < Infinity ? ` to ${most}` : ''}`);
}

const MAX_DEPTH = 10;

/** Takes the key out of what the server says, before anybody can write it in a log. */
export function withoutKey(key: string) {
  const forms = [key, encodeURIComponent(key)];
  const clean = (text: string) => forms.reduce((result, form) => result.replaceAll(form, '[key]'), text);
  const cleanAll = (value: unknown, depth = 0): unknown => {
    if (typeof value === 'string') return clean(value);
    if (!value || typeof value !== 'object') return value;
    if (depth === MAX_DEPTH) return '…';
    if (Array.isArray(value)) return value.map((item) => cleanAll(item, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [clean(name), cleanAll(item, depth + 1)]));
  };
  return { clean, cleanAll };
}
