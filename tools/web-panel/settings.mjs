// What the panel is told at start. With something wrong it does not start, and says what without showing any value.
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';

import { parseUsers } from './users.mjs';

/** Shorter, it could be a word: the answers are searched for it, to take it out. */
const MIN_KEY = 16;

/** @param {Record<string, string | undefined>} env */
export function settingsFrom(env) {
  const text = (name, fallback) => {
    const value = env[name] || fallback;
    if (value === undefined) throw new Error(`${name} is not set`);
    return value;
  };
  const number = (name, fallback, min, max, unit) => {
    const value = Number(env[name] || fallback);
    if (!(value >= min && value <= max)) throw new Error(`${name} must be a number of ${unit} from ${min} to ${max}`);
    return value;
  };

  const key = text('INSTANCE_KEY');
  if (key.length < MIN_KEY) throw new Error(`INSTANCE_KEY must have at least ${MIN_KEY} characters`);
  const port = number('PORT', 8096, 0, 65_535, 'port');
  const origin = panelOrigin(text('PANEL_URL', `http://localhost:${port}`));
  const isHttps = origin.startsWith('https:');
  // Wrong, it either keeps everybody out after a few bad passwords, or lets who guesses say another address each time.
  if (isHttps && !['true', 'false'].includes(env.TRUST_PROXY))
    throw new Error(
      'With https, set TRUST_PROXY: true if a proxy of yours adds the address to X-Forwarded-For, or false',
    );
  const users = parseUsers(env.PANEL_USERS);

  return {
    url: apiUrl('YAPYETI_URL', text('YAPYETI_URL', 'http://127.0.0.1:8080')),
    instance: text('INSTANCE'),
    key,
    users,
    owners: ownersOf(env.PANEL_OWNERS, users),
    origin,
    isHttps,
    trustProxy: env.TRUST_PROXY === 'true',
    sessionMs: number('SESSION_HOURS', 12, 0.001, 720, 'hours') * 3_600_000,
    pollMs: number('POLL_SECONDS', 3, 0.1, 60, 'seconds') * 1_000,
    phonePage: phonePage(env.PHONE_PAGE_URL),
    phone: phoneInside(env),
    dataDir: text('DATA_DIR', fileURLToPath(new URL('./data', import.meta.url))),
    host: text('HOST', '127.0.0.1'),
    port,
  };
}

/** What opens the calls or the chats goes there. */
function apiUrl(name, text) {
  const url = text.replace(/\/+$/, '');
  const { protocol, hostname, username, password } = URL.canParse(url) ? new URL(url) : {};
  const isNear = isIPv4(hostname)
    ? /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(hostname)
    : /^[\w-]+$|\.(local|internal|lan)$|^\[(::1\]|f[cd])/.test(hostname);
  if (username || password || !(protocol === 'https:' || (protocol === 'http:' && isNear)))
    throw new Error(`${name} must be https, or http on this machine or a private network, without user or password`);
  return url;
}

/** Where people open the page. With http, their password and the chats would go in the clear through the network. */
function panelOrigin(url) {
  const { protocol, hostname, origin } = URL.canParse(url) ? new URL(url) : {};
  const isHere = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  if (protocol === 'https:' || (protocol === 'http:' && isHere)) return origin;
  throw new Error('PANEL_URL must be https://, or http://localhost for only this computer');
}

/** Somebody has to be able to connect WhatsApp, and a name that is misspelled would leave an owner without it. */
function ownersOf(text = '', users) {
  const owners = new Set(text.split(/[\s,]+/).filter(Boolean));
  if (!owners.size) throw new Error('PANEL_OWNERS is not set: the names of PANEL_USERS that can see the QR');
  for (const name of owners)
    if (!users.has(name)) throw new Error('PANEL_OWNERS has a name that is not in PANEL_USERS');
  return owners;
}

/** The page of tools/voip-browser-phone, or nothing. */
function phonePage(url) {
  if (!url) return undefined;
  if (URL.canParse(url) && ['https:', 'http:'].includes(new URL(url).protocol)) return new URL(url).href;
  throw new Error('PHONE_PAGE_URL must be an address with https:// or http://');
}

/** The phone inside the panel: with all that it takes, or none. Halfway, people would wait for calls that never ring. */
function phoneInside(env) {
  const [url, user, password] = [env.PHONE_SERVICE_URL, env.PHONE_USER, env.PHONE_PASSWORD];
  if (!url && !user && !password) return undefined;
  const all = {
    PHONE_SERVICE_URL: url,
    PHONE_USER: user,
    PHONE_PASSWORD: password,
    PHONE_PAGE_URL: env.PHONE_PAGE_URL,
  };
  const missing = Object.keys(all).filter((name) => !all[name]);
  if (missing.length) throw new Error(`For the phone inside the panel, set also ${missing.join(' and ')}`);
  if (password.length < MIN_KEY) throw new Error(`PHONE_PASSWORD must have at least ${MIN_KEY} characters`);
  // The phone only lets in who says that comes from its own page.
  const { origin } = new URL(phonePage(env.PHONE_PAGE_URL));
  return { service: apiUrl('PHONE_SERVICE_URL', url), origin, user, password };
}
