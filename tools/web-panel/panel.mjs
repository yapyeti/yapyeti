// A panel in the browser for the WhatsApp of one instance of YapYeti: whether it is connected, its chats, and to answer them.
//
// The page never talks to YapYeti. It asks this service, with a user and a password, and this service asks the API with the
// key of the instance, which stays here. What the page can ask for, and what it gets, is in API.md.
//
// Environment: YAPYETI_URL, INSTANCE, INSTANCE_KEY, PANEL_USERS, PANEL_OWNERS, PANEL_URL, TRUST_PROXY, SESSION_HOURS,
// POLL_SECONDS, PHONE_PAGE_URL, HOST, PORT.
// Keys, passwords, messages, names and numbers are never logged. The user who signs in, or connects WhatsApp, is.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { isIPv6 } from 'node:net';

import { dispositionOf, MAX_FILE_BYTES, shownAs } from './files.mjs';
import { Inbox } from './inbox.mjs';
import { hasKey, hideKeys, keepSecret } from './keys.mjs';
import { Refusal } from './refusal.mjs';
import { Sends } from './sends.mjs';
import { settingsFrom } from './settings.mjs';
import { Room, Turns } from './turns.mjs';
import { Allowance, Door, MAX_PAGES_PER_USER, Sessions } from './users.mjs';
import { createYapYeti, GlobalKeyError } from './yapyeti.mjs';

const MB = 1_048_576;
const BEAT_MS = 15_000; // proxies cut what is silent for a minute, and a page knows that the network is not cut
const MAX_PAGES = 200;
/** The log says it of every page, once, and not without end. */
const cutLines = new Allowance(MAX_PAGES, 1);
/** What waits for a page to read it. The longest message takes 400 KB. */
const MAX_UNREAD_BYTES = MB;
/** For a page that has more than that to come back. */
const MAX_BEHIND_MS = 10_000;
const MAX_LOGIN_BYTES = 4 * 1_024;
const MAX_BODY_BYTES = 64 * 1_024;
const MAX_CONNECTIONS = 1_000;
const REQUEST_TIMEOUT_MS = 10_000;
const STALL_MS = 20_000;
const ANSWER_MAX_MS = 5 * 60_000;
/** Smaller answers are not counted, so that what went wrong can always be said. */
const SMALL_ANSWER_BYTES = 16 * 1_024;
const SMALL_FILE_BYTES = 2 * MB;
const NUMBER = /^[1-9]\d{4,14}$/;

/** Condition 1.b of LICENSE: whoever runs the system has to see it. Do not remove it. */
const NOTICE = 'This system uses Evolution API';
const PROJECT = 'https://github.com/yapyeti/yapyeti/blob/main';
const { version: VERSION } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

const settings = settingsFrom(process.env);
keepSecret(settings.key);
const { origin: ORIGIN, isHttps: IS_HTTPS } = settings;
// With `__Host-` no other address of the same domain can put its own.
const COOKIE = IS_HTTPS ? '__Host-panel' : 'panel';

const log = (message) => console.log(`${new Date().toISOString()} ${message}`);
/** For what anybody can cause without a password: repeated without end, it would push the rest out of the log. */
const strangerLines = new Allowance(100, 1);
const logStranger = (message) => strangerLines.take() && log(message);

function stopForGlobalKey() {
  console.error(
    'INSTANCE_KEY is the global key, which opens every instance. Use the key of the instance: the `hash` of instance/create',
  );
  process.exit(1);
}

// ---- what leaves

/** Everything that is said to a page is written here. */
const say = (value) => Buffer.from(hideKeys(JSON.stringify(value)));
/** In bytes, all the pages wait for the same ones: as a text, each one would have its own copy. */
const encodeEvent = (type, data) =>
  Buffer.concat([Buffer.from(`event: ${type}\ndata: `), say(data), Buffer.from('\n\n')]);

const HEADERS = {
  'content-security-policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    // `data:` is the QR and `blob:` the files of the messages, which the page asks for with fetch.
    "img-src 'self' data: blob:",
    'media-src blob:',
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join('; '),
  'permissions-policy': 'microphone=(), camera=(), geolocation=()',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
  ...(IS_HTTPS && { 'strict-transport-security': 'max-age=31536000' }),
};

/** The rest is asked for each time, so that a new version is not mixed with the one before. */
const CAN_WAIT = { 'cache-control': 'private, max-age=3600' };
const page = (name, type) => ({
  headers: { ...HEADERS, 'content-type': type, ...(/^(font|image)\//.test(type) && CAN_WAIT) },
  body: readFileSync(new URL(`./page/${name}`, import.meta.url)),
});
const FILES = new Map([
  ['/', page('index.html', 'text/html; charset=utf-8')],
  ['/api.js', page('api.js', 'text/javascript; charset=utf-8')],
  ['/booth-day.webp', page('booth-day.webp', 'image/webp')],
  ['/booth-night.webp', page('booth-night.webp', 'image/webp')],
  ['/booth.css', page('booth.css', 'text/css; charset=utf-8')],
  ['/changes.js', page('changes.js', 'text/javascript; charset=utf-8')],
  ['/compose.js', page('compose.js', 'text/javascript; charset=utf-8')],
  ['/connection.js', page('connection.js', 'text/javascript; charset=utf-8')],
  ['/conversation.js', page('conversation.js', 'text/javascript; charset=utf-8')],
  ['/crown.js', page('crown.js', 'text/javascript; charset=utf-8')],
  ['/dom.js', page('dom.js', 'text/javascript; charset=utf-8')],
  ['/files.js', page('files.js', 'text/javascript; charset=utf-8')],
  ['/icon.svg', page('icon.svg', 'image/svg+xml')],
  ['/inbox.css', page('inbox.css', 'text/css; charset=utf-8')],
  ['/links.js', page('links.js', 'text/javascript; charset=utf-8')],
  ['/list.js', page('list.js', 'text/javascript; charset=utf-8')],
  ['/live.js', page('live.js', 'text/javascript; charset=utf-8')],
  ['/load.js', page('load.js', 'text/javascript; charset=utf-8')],
  ['/login.js', page('login.js', 'text/javascript; charset=utf-8')],
  ['/look.js', page('look.js', 'text/javascript; charset=utf-8')],
  ['/notices.js', page('notices.js', 'text/javascript; charset=utf-8')],
  ['/pages.css', page('pages.css', 'text/css; charset=utf-8')],
  ['/pages.js', page('pages.js', 'text/javascript; charset=utf-8')],
  ['/panel.css', page('panel.css', 'text/css; charset=utf-8')],
  ['/panel.js', page('panel.js', 'text/javascript; charset=utf-8')],
  ['/routes.js', page('routes.js', 'text/javascript; charset=utf-8')],
  ['/saira-latin.woff2', page('saira-latin.woff2', 'font/woff2')],
  ['/saira.css', page('saira.css', 'text/css; charset=utf-8')],
  ['/send-box.js', page('send-box.js', 'text/javascript; charset=utf-8')],
  ['/sending.js', page('sending.js', 'text/javascript; charset=utf-8')],
  ['/session.js', page('session.js', 'text/javascript; charset=utf-8')],
  ['/store.js', page('store.js', 'text/javascript; charset=utf-8')],
  ['/texts.js', page('texts.js', 'text/javascript; charset=utf-8')],
  ['/theme.js', page('theme.js', 'text/javascript; charset=utf-8')],
  ['/words.js', page('words.js', 'text/javascript; charset=utf-8')],
]);

// ---- what the panel keeps

const door = new Door(settings.users);
const sessions = new Sessions(settings.sessionMs, 1);
const api = createYapYeti({ ...settings, onGlobalKey: stopForGlobalKey });
const inbox = new Inbox(api, { pollMs: settings.pollMs, encode: encodeEvent, log });
const sends = new Sends(api, inbox);
// An answer of YapYeti is several times larger in memory than on its way, so only so many at once.
const reads = new Turns({ atOnce: 6, perPerson: 3, waiting: 40 });
/** What was read and its page has not taken yet. */
const unread = new Room({ total: 48 * MB, perPerson: 16 * MB });
/** A file is whole in the memory until the page has it. The small ones do not wait behind a large one. */
const smallFiles = new Turns({ atOnce: 6, perPerson: 3, waiting: 40 });
const largeFiles = new Turns({ atOnce: 2, perPerson: 1, waiting: 10 });

/** Two owners at once would undo what the other one starts. */
const links = new Turns({ atOnce: 1, perPerson: 1, waiting: 4 });
let lastLink;

const roleOf = (user) => (settings.owners.has(user) ? 'owner' : 'team');

/** An open page: the events that go to it, for as long as it stays. */
class Page {
  static open = new Set();
  static of = (user) => [...Page.open].filter((one) => one.session.user === user);

  constructor(res, session) {
    Object.assign(this, { res, session });
    // The oldest can be one that was left without closing, so the new one is the one that stays.
    const own = Page.of(session.user).filter((one) => !one.isOver);
    if (own.length >= MAX_PAGES_PER_USER) own[0].end('replaced');
    Page.open.add(this);
    session.pages.add(this);
    const beats = setInterval(() => this.write(encodeEvent('beat', {})), BEAT_MS);
    res.once('close', () => {
      clearInterval(beats);
      clearTimeout(this.behind);
      Page.open.delete(this);
      session.pages.delete(this);
      inbox.leave(this);
    });
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' });
    inbox.enter(this);
  }

  /** Many long messages at once are more than a page takes in a moment. It misses the rest, and then loads it. */
  write(event) {
    if (this.isOver || this.isBehind) return;
    this.res.write(event);
    if (this.res.writableLength <= MAX_UNREAD_BYTES) return;
    this.isBehind = true;
    this.behind = setTimeout(() => this.cut(), MAX_BEHIND_MS);
    this.res.once('drain', () => {
      clearTimeout(this.behind);
      this.isBehind = false;
      inbox.catchUp(this);
    });
  }

  cut() {
    this.isOver = true;
    if (cutLines.take()) log('a page was cut: it does not read');
    this.res.destroy();
  }

  /** `replaced` and `signedOut` are not to be opened again by themselves. Without a reason, the browser comes back. */
  end(why) {
    if (this.isOver) return;
    this.isOver = true;
    this.res.end(why && encodeEvent(why, {}));
    setTimeout(() => this.res.destroy(), 2_000).unref();
  }

  signOut() {
    this.end('signedOut');
  }
}

// ---- who asks

const sessionOf = (req) => {
  const cookies = (req.headers.cookie ?? '').split(/;\s*/);
  return sessions.find(cookies.find((one) => one.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1));
};
const cookie = (value, seconds) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${IS_HTTPS ? '; Secure' : ''}`;

/** Who is trying a password. Whoever has an IPv6 has a whole network of them. */
function addressOf(req) {
  // The last one is the one that the proxy adds: the others come from the request.
  const forwarded = settings.trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim();
  // Some proxies write the port too: each connection would look like somebody else.
  const [, inBrackets, withPort] = /^(?:\[(.*)\](?::\d+)?|([\d.]+):\d+)$/.exec(forwarded) ?? [];
  const address = (inBrackets || withPort || forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/i, '');
  if (!isIPv6(address)) return address.slice(0, 64);
  const [start, end] = address.split('::');
  const groups = start.split(':').filter(Boolean);
  const missing = end === undefined ? 0 : 8 - groups.length - end.split(':').filter(Boolean).length;
  return [...groups, ...Array(Math.max(0, missing)).fill('0'), ...(end ?? '').split(':')].slice(0, 4).join(':');
}

async function readJson(req, maxBytes) {
  const size = Number(req.headers['content-length'] ?? 0);
  if (size > maxBytes) throw new Refusal(413, 'badRequest');
  // In one piece: from a slow network it can come byte by byte.
  const bytes = Buffer.alloc(size);
  let at = 0;
  for await (const chunk of req) at += chunk.copy(bytes, at);
  try {
    const body = JSON.parse(bytes.toString('utf8') || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // the same as what is not an object
  }
  throw new Refusal(400, 'badRequest');
}

// ---- what can be asked

/** Runs with a turn, which it gives back when it has its answer. */
async function read({ session, signal }, work, turns = reads) {
  const leave = await turns.take(session.user, signal);
  try {
    return await work();
  } finally {
    leave();
  }
}

async function logIn({ req, session, answer }) {
  const { user: name, password } = await readJson(req, MAX_LOGIN_BYTES);
  const { user, status, retryAfter } = await door.enter(name, password, addressOf(req));
  if (!user) {
    // The name is not written: people type their password there by mistake.
    logStranger(`login refused: ${status}`);
    throw new Refusal(status, { 401: 'wrongPassword', 429: 'tooManyTries' }[status] ?? 'busy', retryAfter);
  }
  log(`login: ${user}`);
  if (session) {
    // The browser keeps only the new cookie, so nobody could close the one before. Its other tabs come back with the new
    // one: they are not told that nobody is in.
    for (const one of session.pages) one.end();
    sessions.close(session);
  }
  const setCookie = cookie(sessions.open(user), Math.ceil(settings.sessionMs / 1_000));
  answer(200, { user, role: roleOf(user) }, { 'set-cookie': setCookie });
}

/** An answer that is not read, or never ends, does not stay: it has something in the memory, and a connection. */
function limitTime(res) {
  res.setTimeout(STALL_MS, () => res.destroy());
  const last = setTimeout(() => res.destroy(), ANSWER_MAX_MS);
  res.once('close', () => clearTimeout(last));
}

/** The most that a file can have. In mp4 it is another size, which depends on how long it is. */
function maxBytesOf({ size, seconds = 0 }, asMp4) {
  const said = asMp4 ? Math.max((size ?? MAX_FILE_BYTES) * 8, seconds * 20_000) : (size ?? MAX_FILE_BYTES) * 1.1;
  return Math.min(MAX_FILE_BYTES, Math.ceil(said) + 65_536);
}

/** The file of a message. The turn is kept until the page has it, as the bytes are here until then. */
async function sendFile({ res, params: [chatId, messageId], query, session, signal }) {
  const as = query.get('as');
  if (as && !['mp4', 'download'].includes(as)) throw new Refusal(400, 'badRequest');
  const row = await read({ session, signal }, () => inbox.rowOf(chatId, messageId, signal));
  if (!row.file) throw new Refusal(404, 'noFile');
  if (row.file.size > MAX_FILE_BYTES) throw new Refusal(413, 'tooLarge');
  if (as === 'mp4' && !['voice', 'audio'].includes(row.type)) throw new Refusal(400, 'badRequest');

  const maxBytes = maxBytesOf(row.file, as === 'mp4');
  const leave = await (maxBytes > SMALL_FILE_BYTES ? largeFiles : smallFiles).take(session.user, signal);
  try {
    const bytes = await api.file(row, { maxBytes, asMp4: as === 'mp4', signal });
    if (hasKey(bytes)) throw new Refusal(403, 'fileBlocked');
    const type = as === 'download' ? undefined : shownAs(row.type, bytes);
    if (!type && as !== 'download') throw new Refusal(415, 'notWhatItSays');
    signal.throwIfAborted(); // from here on it is `close` that gives the turn back
    res.once('close', leave);
    limitTime(res);
    res.writeHead(200, {
      ...HEADERS,
      'content-type': type ?? 'application/octet-stream',
      'content-length': bytes.length,
      'content-disposition': dispositionOf(row.file.name, !!type),
      // Opened by itself, it is a page without anything, and not one of the panel.
      'content-security-policy': "default-src 'none'; sandbox",
    });
    res.end(bytes);
  } catch (error) {
    leave();
    throw error;
  }
}

const ID = '([\\w-]{1,64})';
const route = (method, path, run, who = 'team') => ({ method, path: new RegExp(`^${path}$`), run, who });
/** All that there is. `who`: anybody, the team (whoever is in) or an owner. */
const ROUTES = [
  // Not a 401: there is nothing wrong in not being in yet, and the browser would write it as an error.
  route(
    'GET',
    '/api/session',
    ({ session, answer }) => answer(200, session ? { user: session.user, role: roleOf(session.user) } : { user: null }),
    'anybody',
  ),
  route('POST', '/api/login', logIn, 'anybody'),
  route(
    'POST',
    '/api/logout',
    ({ session, answer }) => {
      if (session) sessions.close(session);
      answer(200, {}, { 'set-cookie': cookie('', 0) });
    },
    'anybody',
  ),

  route('GET', '/api/events', ({ res, session }) => {
    // The ones that are closing count too.
    if (Page.open.size >= MAX_PAGES || Page.of(session.user).length >= 2 * MAX_PAGES_PER_USER)
      throw new Refusal(503, 'busy', 30);
    new Page(res, session);
  }),
  route('GET', '/api/about', async ({ answer }) => {
    const yapyeti = await api.version().catch(() => undefined);
    answer(200, {
      panel: VERSION,
      yapyeti: yapyeti ?? null,
      notice: NOTICE,
      links: {
        documentation: `${PROJECT}/docs/web-panel.md`,
        license: `${PROJECT}/LICENSE`,
        sendLimits: `${PROJECT}/docs/send-limits.md`,
        phone: settings.phonePage ?? null,
      },
    });
  }),

  route('GET', '/api/chats', async (ask) => ask.answer(200, await read(ask, () => inbox.list(ask.query.get('after'))))),
  route('GET', `/api/chats/${ID}/messages`, async (ask) => {
    const {
      params: [chatId],
      query,
      signal,
      answer,
    } = ask;
    const found = await read(ask, () => inbox.messages(chatId, query.get('before'), signal));
    answer(200, { ...found, sends: sends.of(found.chat.id) });
  }),
  route('POST', `/api/chats/${ID}/messages`, async ({ req, params: [chatId], session, answer }) => {
    const { id, text } = await readJson(req, MAX_BODY_BYTES);
    answer(202, sends.add({ id, text, chatId, by: session.user }));
  }),
  route('POST', `/api/chats/${ID}/read`, async (ask) => {
    await read(ask, () => inbox.markRead(ask.params[0]));
    ask.answer(200, {});
  }),
  route('GET', `/api/chats/${ID}/files/${ID}`, sendFile),
  route('GET', '/api/sends', ({ answer }) => answer(200, { sends: sends.pending() })),
  route('DELETE', `/api/sends/${ID}`, ({ params: [id], answer }) => {
    sends.discard(id);
    answer(200, {});
  }),

  route(
    'POST',
    '/api/connection/connect',
    async (asked) => {
      const { req, session, answer } = asked;
      const { number } = await readJson(req, MAX_LOGIN_BYTES);
      if (number !== undefined && !(typeof number === 'string' && NUMBER.test(number)))
        throw new Refusal(400, 'badNumber');
      const found = await read(asked, () => api.connect(number), links);
      const line = `${session.user} asked to connect WhatsApp: ${found.state}`;
      if (line !== lastLink) log(line); // the page asks each few seconds
      lastLink = line;
      inbox.lookAgain();
      answer(200, found);
    },
    'owner',
  ),
  route(
    'POST',
    '/api/connection/restart',
    async (asked) => {
      log(`${asked.session.user} asked to restart the connection`);
      await read(asked, () => api.restart(), links);
      inbox.lookAgain();
      asked.answer(200, {});
    },
    'owner',
  ),
];

/** Who may, before anything is read. */
function check(found, req, session) {
  // The browser always says where these come from. Another page cannot sign anybody in or out, nor send.
  if (req.method !== 'GET' && req.headers.origin !== ORIGIN) throw new Refusal(403, 'otherOrigin');
  // Older browsers do not say it. There the cookie does not go with what another page asks for.
  if (!['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']))
    throw new Refusal(403, 'otherOrigin');
  if (found.who === 'anybody') return;
  if (!session) throw new Refusal(401, 'signedOut');
  if (!session.person.asks.take()) throw new Refusal(429, 'tooManyRequests', 5);
  if (found.who === 'owner' && roleOf(session.user) !== 'owner') throw new Refusal(403, 'ownerOnly');
}

async function handle(req, res) {
  let session;
  const answer = (status, body, headers = {}) => {
    if (res.headersSent || res.destroyed) return;
    const said = say(body);
    if (said.length > SMALL_ANSWER_BYTES) res.once('close', unread.take(session?.user, said.length));
    res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8', ...headers });
    limitTime(res);
    res.end(said);
  };
  const [path, search] = req.url.split('?');
  const file = req.method === 'GET' && FILES.get(path);
  if (file) {
    limitTime(res);
    return res.writeHead(200, file.headers).end(file.body);
  }
  if (path === '/health') return answer(200, {});

  const gone = new AbortController();
  res.once('close', () => gone.abort());
  try {
    const found = ROUTES.find((one) => one.method === req.method && one.path.test(path));
    if (!found) throw new Refusal(404, 'noRoute');
    session = sessionOf(req);
    check(found, req, session);
    const params = found.path.exec(path).slice(1);
    await found.run({ req, res, session, params, query: new URLSearchParams(search), signal: gone.signal, answer });
  } catch (error) {
    if (gone.signal.aborted) return;
    const { status = 500, code, retryAfter } = error instanceof Refusal ? error : { code: 'failed' };
    if (status === 500) logStranger(`a request failed: ${error.code ?? error.name}`);
    answer(status, { error: code, retryAfter }, retryAfter && { 'retry-after': String(retryAfter) });
  }
}

// ---- start and stop

const busy = new WeakSet();
/**
 * Without Host, or with a body in pieces: each piece takes far more memory than its byte. No page sends them, and whoever
 * reads a body here knows its length before.
 */
const isStrange = ({ httpVersion, headers }) =>
  (httpVersion === '1.1' && headers.host === undefined) || headers['transfer-encoding'] !== undefined;
/**
 * One request at a time from each connection, as browsers and proxies do. Many at once, from somebody who does not read
 * the answers, would fill the memory before any password. What Node answers by itself would not pass through here: a request
 * without Host, or with an Expect, which no browser sends. What it cannot read, it answers once and closes.
 */
const server = http.createServer({ requireHostHeader: false }, (req, res) => {
  const { socket } = req;
  if (socket.destroyed) return;
  if (busy.has(socket) || isStrange(req)) return socket.destroy();
  busy.add(socket);
  for (const end of ['finish', 'close']) res.once(end, () => busy.delete(socket));
  void handle(req, res);
});
for (const event of ['checkContinue', 'checkExpectation']) server.on(event, ({ socket }) => socket.destroy());
server.maxConnections = MAX_CONNECTIONS;
server.requestTimeout = REQUEST_TIMEOUT_MS;
server.headersTimeout = REQUEST_TIMEOUT_MS;

setInterval(() => sessions.sweep(), Math.min(30_000, settings.sessionMs / 4)).unref();

// Before anybody can come in. If YapYeti does not answer yet, it is asked again before the first question.
await api.check().catch((error) => {
  if (error instanceof GlobalKeyError) return;
  log(`YapYeti does not answer yet, or does not take the key: ${error.code ?? error.name}`);
});

server.listen(settings.port, settings.host, () => log(`panel on port ${server.address().port}, for ${ORIGIN}`));

let isStopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    if (isStopping) return;
    isStopping = true;
    server.close();
    // To cut a message halfway leaves nobody knowing whether it went out.
    await sends.stop();
    for (const one of Page.open) one.res.end();
    setTimeout(() => process.exit(), 200);
  });
}
