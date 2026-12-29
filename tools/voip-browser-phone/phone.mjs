// A phone in the browser for the WhatsApp calls of one instance of YapYeti.
//
// Two servers. One has the page, for people: it asks for a user and a password, and goes behind a proxy with HTTPS.
// The other one is a voice connector (docs/voice/connector-protocol.md, version 1), only for YapYeti. The key of the
// instance stays here: the page asks this service, and this service asks the API.
//
// Environment: YAPYETI_URL, INSTANCE, INSTANCE_KEY, CONNECTOR_TOKEN, PHONE_USERS, PHONE_URL, TRUST_PROXY, SESSION_HOURS,
// RING_SECONDS, CALLS_PER_MINUTE, HOST, PORT, CONNECTOR_PORT, PING_INTERVAL_MS.
// Keys, passwords, and the numbers and names of the calls are never logged. The user who signs in is.
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';

import { WebSocket, WebSocketServer } from 'ws';

import { Line } from './line.mjs';
import { Allowance, Door, MAX_PAGES_PER_USER, parseUsers, Sessions } from './users.mjs';

const PAGE_PING_MS = 3_000; // a page that is cut from the network is noticed in six seconds at most
const MAX_MESSAGE_BYTES = 64 * 1_024;
const MAX_BODY_BYTES = 4 * 1_024;
// All together: with what each one can keep, it is what the pages can take of the memory.
const MAX_PAGES = 200;
const MAX_PAGE_MESSAGE_BYTES = 16 * 1_024; // its voice comes in pieces of 1,280
// The voice comes in 25 pieces a second, and all that waited comes at once when the network returns.
const FRAMES_AT_ONCE = 2_000;
const FRAMES_PER_SECOND = 200;
const MAX_UNREAD_BYTES = 128 * 1_024; // the voice stops much before, at MAX_BACKLOG_BYTES of line.mjs
const MAX_UNREAD_PONG_BYTES = 1_024;
const CLOSE_TIMEOUT_MS = 2_000;
const MAX_ID_LENGTH = 200;
const STOP_TIMEOUT_MS = 4_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const NUMBER = /^[1-9]\d{4,14}$/;
const MAX_CONNECTIONS = 500;
const REQUEST_TIMEOUT_MS = 10_000;
const SIGNED_OUT = 4401;

const env = (name, fallback) => {
  const value = process.env[name] || fallback;
  if (value === undefined) throw new Error(`${name} is not set`);
  return value;
};
const numberFrom = (name, fallback, min, max, unit) => {
  const value = Number(process.env[name] || fallback);
  if (!(value >= min && value <= max)) throw new Error(`${name} must be a number of ${unit} from ${min} to ${max}`);
  return value;
};

const CONNECTOR_TOKEN = env('CONNECTOR_TOKEN');
if (CONNECTOR_TOKEN.length < 16) throw new Error('CONNECTOR_TOKEN must have at least 16 characters');
const INSTANCE = env('INSTANCE');
const INSTANCE_KEY = env('INSTANCE_KEY');
const YAPYETI_URL = env('YAPYETI_URL', 'http://127.0.0.1:8080').replace(/\/+$/, '');
checkApiUrl();
const HOST = env('HOST', '127.0.0.1');
const PORT = numberFrom('PORT', 8100, 0, 65_535, 'port');
const CONNECTOR_PORT = numberFrom('CONNECTOR_PORT', 8099, 0, 65_535, 'port');
const PING_INTERVAL_MS = numberFrom('PING_INTERVAL_MS', 15_000, 100, 600_000, 'milliseconds');
const RING_MS = numberFrom('RING_SECONDS', 60, 1, 300, 'seconds') * 1_000;
const CALLS_PER_MINUTE = numberFrom('CALLS_PER_MINUTE', 10, 1, 1_000, 'calls');
const SESSION_MS = numberFrom('SESSION_HOURS', 12, 0.001, 720, 'hours') * 3_600_000;
const USERS = parseUsers(process.env.PHONE_USERS);

/** The key of the instance goes there. */
function checkApiUrl() {
  const { protocol, hostname, username, password } = URL.canParse(YAPYETI_URL) ? new URL(YAPYETI_URL) : {};
  const isNear = isIPv4(hostname)
    ? /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(hostname)
    : /^[\w-]+$|\.(local|internal|lan)$|^\[(::1\]|f[cd])/.test(hostname);
  if (username || password || !(protocol === 'https:' || (protocol === 'http:' && isNear)))
    throw new Error('YAPYETI_URL must be https, or http on this machine or a private network, without user or password');
}

/** Where people open the page. A browser gives the microphone, and hides the password on its way, only there. */
function phoneOrigin() {
  const text = env('PHONE_URL', `http://localhost:${PORT}`);
  const { protocol, hostname, origin } = URL.canParse(text) ? new URL(text) : {};
  const isHere = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  if (protocol === 'https:' || (protocol === 'http:' && isHere)) return origin;
  throw new Error('PHONE_URL must be https://, or http://localhost: elsewhere the browser does not give the microphone');
}
const ORIGIN = phoneOrigin();
const IS_HTTPS = ORIGIN.startsWith('https:');
// Wrong, it either keeps everybody out after a few bad passwords, or lets who guesses say another address each time.
if (IS_HTTPS && !['true', 'false'].includes(process.env.TRUST_PROXY))
  throw new Error('With https, set TRUST_PROXY: true if a proxy of yours adds the address to X-Forwarded-For, or false');
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';

// With `__Host-` no other address of the same domain can put its own.
const COOKIE = IS_HTTPS ? '__Host-phone' : 'phone';

const log = (message) => console.log(`${new Date().toISOString()} ${message}`);
/** For what anybody can cause without a password: repeated without end, it would push the rest out of the log. */
const strangerLines = new Allowance(100, 1);
const logStranger = (message) => strangerLines.take() && log(message);

const door = new Door(USERS);
const sessions = new Sessions(SESSION_MS, CALLS_PER_MINUTE);
const line = new Line({ apiUrl: YAPYETI_URL, instance: INSTANCE, key: INSTANCE_KEY, ringMs: RING_MS }, log);

// ---- the page

const HEADERS = {
  'content-security-policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    // Written whole: for some browsers 'self' does not take in the WebSocket.
    `connect-src 'self' ${ORIGIN.replace(/^http/, 'ws')}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join('; '),
  'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
  ...(IS_HTTPS && { 'strict-transport-security': 'max-age=31536000' }),
};

const file = (name, type, headers) => ({
  headers: { ...HEADERS, 'content-type': type, ...headers },
  body: readFileSync(new URL(`./page/${name}`, import.meta.url)),
});
/** The font and the pictures: a week, because they are up to 430 KB each time that the page is opened. */
const kept = (name, type) => [`/${name}`, file(name, type, { 'cache-control': 'public, max-age=604800' })];
const FILES = new Map([
  ['/', file('index.html', 'text/html; charset=utf-8')],
  ['/phone.css', file('phone.css', 'text/css; charset=utf-8')],
  ['/icon.svg', file('icon.svg', 'image/svg+xml')],
  ['/logo-dark.svg', file('logo-dark.svg', 'image/svg+xml')],
  ['/logo-light.svg', file('logo-light.svg', 'image/svg+xml')],
  kept('saira-latin.woff2', 'font/woff2'),
  ['/scene.css', file('scene.css', 'text/css; charset=utf-8')],
  kept('breath.webp', 'image/webp'),
  kept('dawn-tall.webp', 'image/webp'),
  kept('dawn-wide.webp', 'image/webp'),
  kept('day-bank.webp', 'image/webp'),
  kept('day-booth-small.webp', 'image/webp'),
  kept('day-booth.webp', 'image/webp'),
  kept('day-sky.webp', 'image/webp'),
  kept('day-snow.webp', 'image/webp'),
  kept('night-bank.webp', 'image/webp'),
  kept('night-booth-small.webp', 'image/webp'),
  kept('night-booth.webp', 'image/webp'),
  kept('night-face-small.webp', 'image/webp'),
  kept('night-face.webp', 'image/webp'),
  kept('night-sky.webp', 'image/webp'),
  kept('night-snow.webp', 'image/webp'),
  ...['phone', 'sound', 'texts', 'worklet', 'keypad', 'keypad-texts', 'scene'].map((name) => [
    `/${name}.js`,
    file(`${name}.js`, 'text/javascript; charset=utf-8'),
  ]),
]);

const sessionOf = (req) => {
  const cookies = (req.headers.cookie ?? '').split(/;\s*/);
  return sessions.find(cookies.find((one) => one.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1));
};
const cookie = (value, seconds) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${IS_HTTPS ? '; Secure' : ''}`;

/** Who is trying a password. Whoever has an IPv6 has a whole network of them. */
function addressOf(req) {
  // The last one is the one that the proxy adds: the others come from the request.
  const forwarded = TRUST_PROXY && req.headers['x-forwarded-for']?.split(',').at(-1).trim();
  // Some proxies write the port too: each connection would look like somebody else.
  const [, inBrackets, withPort] = /^(?:\[(.*)\](?::\d+)?|([\d.]+):\d+)$/.exec(forwarded) ?? [];
  const address = (inBrackets || withPort || forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/i, '');
  if (!isIPv6(address)) return address.slice(0, 64);
  const [start, end] = address.split('::');
  const groups = start.split(':').filter(Boolean);
  const missing = end === undefined ? 0 : 8 - groups.length - end.split(':').filter(Boolean).length;
  return [...groups, ...Array(Math.max(0, missing)).fill('0'), ...(end ?? '').split(':')].slice(0, 4).join(':');
}

async function readJson(req) {
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > MAX_BODY_BYTES) return undefined;
  }
  try {
    return JSON.parse(text) ?? undefined;
  } catch {
    return undefined;
  }
}

const routes = {
  'GET /health': (_req, answer) => answer(200),
  'GET /session': (req, answer) => {
    const session = sessionOf(req);
    // Not a 401: there is nothing wrong in not being in yet, and the browser would write it as an error.
    answer(200, { user: session?.user ?? null });
  },
  'POST /login': async (req, answer) => {
    const body = await readJson(req);
    if (!body) return answer(400);
    const { user, status, retryAfter } = await door.enter(body.user, body.password, addressOf(req));
    if (!user) {
      // The name is not written: people type their password there by mistake.
      logStranger(`login refused: ${status}`);
      return answer(status, {}, retryAfter && { 'retry-after': String(retryAfter) });
    }
    log(`login: ${user}`);
    answer(200, { user }, { 'set-cookie': cookie(sessions.open(user), Math.ceil(SESSION_MS / 1_000)) });
  },
  'POST /logout': (req, answer) => {
    const session = sessionOf(req);
    if (session) sessions.close(session);
    answer(200, {}, { 'set-cookie': cookie('', 0) });
  },
};

const busy = new WeakSet();
/**
 * Without Host, or with a body that no page sends: in pieces, long, or where nobody reads it. Each piece that waits takes
 * far more memory than its byte.
 */
const isStrange = ({ httpVersion, method, headers }) =>
  (httpVersion === '1.1' && headers.host === undefined) ||
  headers['transfer-encoding'] !== undefined ||
  Number(headers['content-length'] ?? 0) > (method === 'POST' ? MAX_BODY_BYTES : 0);
/**
 * One request at a time from each connection, as browsers and proxies do. Many at once, from somebody who does not read
 * the answers, would fill the memory before any password.
 */
const oneByOne = (handle) => (req, res) => {
  const { socket } = req;
  if (socket.destroyed) return;
  if (busy.has(socket) || isStrange(req)) return socket.destroy();
  busy.add(socket);
  for (const end of ['finish', 'close']) res.once(end, () => busy.delete(socket));
  return handle(req, res);
};
/** The same for a WebSocket, which Node does not pass through the requests. True if it was cut. */
function isUpgradeCut(req, tcp) {
  tcp.on('error', () => tcp.destroy());
  if (req.method === 'GET' && !busy.has(req.socket) && !isStrange(req)) return false;
  req.socket.destroy();
  tcp.destroy();
  return true;
}

const answerPage = async (req, res) => {
  const answer = (status, body = {}, headers = {}) => {
    req.resume(); // a body that nobody reads is not kept until the answer leaves
    res.writeHead(status, { ...HEADERS, 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const [path] = req.url.split('?');
  const found = req.method === 'GET' && FILES.get(path);
  if (found) return res.writeHead(200, found.headers).end(found.body);
  const route = Object.hasOwn(routes, `${req.method} ${path}`) && routes[`${req.method} ${path}`];
  if (!route) return answer(404);
  // The browser always says where a POST comes from. Another page cannot sign anybody in or out.
  if (req.method === 'POST' && req.headers.origin !== ORIGIN) return answer(403);
  try {
    await route(req, answer);
  } catch (error) {
    logStranger(`a request failed: ${error.code ?? error.name}`);
    if (!res.headersSent) answer(500);
  }
};

/** Before the password anybody can connect: without this, slow requests would fill the memory and end the calls. */
function serve(handle) {
  // What Node answers by itself does not go through `oneByOne`: a request without Host, or with an Expect, which no
  // browser sends. What it cannot read, it answers once and closes.
  const server = http.createServer({ requireHostHeader: false }, oneByOne(handle));
  for (const event of ['checkContinue', 'checkExpectation']) server.on(event, ({ socket }) => socket.destroy());
  server.maxConnections = MAX_CONNECTIONS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = REQUEST_TIMEOUT_MS;
  return server;
}
const pageServer = serve(answerPage);

const refuse = (tcp, status) => {
  tcp.once('finish', () => tcp.destroy());
  tcp.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

/** The other side can disappear without closing. If it does not answer a ping before the next one, it is cut. */
function watch(socket, everyMs) {
  let alive = true;
  const pings = setInterval(() => {
    if (!alive) return socket.terminate();
    alive = false;
    socket.ping();
  }, everyMs);
  socket.on('pong', () => (alive = true));
  socket.on('close', () => clearInterval(pings));
}

/** An open page. */
class Page {
  call;
  #frames = new Allowance(FRAMES_AT_ONCE, FRAMES_PER_SECOND);

  constructor(socket, session) {
    Object.assign(this, { socket, session });
    session.pages.add(this);
    session.person.pages++;
    watch(socket, PAGE_PING_MS);
    // The code of a page does not see the pings: with this it knows that the network is not cut.
    const beats = setInterval(() => this.send({ type: 'beat' }), PAGE_PING_MS);
    socket.on('close', () => clearInterval(beats));
    socket.on('error', () => undefined); // `close` always follows
    socket.on('pong', () => this.#fits(this.#frames));
    // The answers to who does not read them would pile up.
    socket.on('ping', (data) => {
      if (this.#fits(this.#frames) && socket.bufferedAmount < MAX_UNREAD_PONG_BYTES) socket.pong(data);
    });
    socket.on('message', (data, isBinary) => {
      if (!this.#fits(isBinary ? this.#frames : session.person.asks)) return;
      if (isBinary) this.call?.fromPage(data);
      else this.#asked(data);
    });
    socket.on('close', () => {
      session.pages.delete(this);
      session.person.pages--;
      line.leave(this);
    });
    line.enter(this);
  }

  /** No page of ours sends that much. Without an end it would fill the memory, and end the calls of everybody. */
  #fits(allowance) {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    if (allowance.take()) return true;
    this.#cut('sends too much');
    return false;
  }

  /** Not `close`: that would wait for the page, which can go on. */
  #cut(why) {
    log(`a page was cut: it ${why}`);
    this.socket.terminate();
  }

  #asked(data) {
    let message;
    try {
      message = JSON.parse(data.toString()) ?? {};
    } catch {
      return;
    }
    const { type, own, id, number } = message;
    if (type === 'hangup') return this.call?.hangUp();
    if (sessions.isOver(this.session)) return this.signOut();
    // It goes back to the page as it came, and an answer that cannot be written would end the service.
    if (own !== undefined && !Number.isSafeInteger(own)) return;
    if (type === 'dial' && typeof number === 'string' && NUMBER.test(number)) return this.#dial(own, number);
    if (typeof id !== 'string' || id.length > MAX_ID_LENGTH) return;
    if (type === 'answer') void line.answer(this, own, id);
    if (type === 'decline') void line.decline(this, id);
  }

  /** WhatsApp can ban the numbers that call without a pause, and this is for people. */
  #dial(own, number) {
    if (this.call) return;
    if (this.session.person.calls.take()) return void line.dial(this, own, number);
    this.send({ type: 'call', own, state: 'ended', direction: 'outgoing', number, reason: 'tooManyCalls' });
  }

  send(message) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > MAX_UNREAD_BYTES) return this.#cut('does not read');
    this.socket.send(JSON.stringify(message));
  }

  sendAudio(pcm, maxWaiting) {
    if (this.socket.readyState === WebSocket.OPEN && this.socket.bufferedAmount < maxWaiting) this.socket.send(pcm);
  }

  callOver() {
    this.call = undefined;
    if (sessions.isOver(this.session)) this.signOut();
  }

  signOut() {
    this.call?.hangUp();
    this.socket.close(SIGNED_OUT); // and it is cut after CLOSE_TIMEOUT_MS
  }
}

let stopping = false;
// A message in many pieces, with pongs between them, would hold far more memory than its own bytes say.
const pageSockets = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_PAGE_MESSAGE_BYTES,
  maxFragments: 4,
  maxBufferedChunks: 128,
  autoPong: false,
  closeTimeout: CLOSE_TIMEOUT_MS,
});

pageServer.on('upgrade', (req, tcp, head) => {
  if (isUpgradeCut(req, tcp)) return;
  if (req.url !== '/line') return refuse(tcp, '404 Not Found');
  // A WebSocket takes the cookie also from the pages of others: only its origin tells them apart.
  if (req.headers.origin !== ORIGIN) return refuse(tcp, '403 Forbidden');
  const session = sessionOf(req);
  if (!session) return refuse(tcp, '401 Unauthorized');
  if (stopping) return refuse(tcp, '503 Service Unavailable');
  if (session.person.pages >= MAX_PAGES_PER_USER) return refuse(tcp, '429 Too Many Requests');
  if (pageSockets.clients.size >= MAX_PAGES) return refuse(tcp, '503 Service Unavailable');
  pageSockets.handleUpgrade(req, tcp, head, (socket) => new Page(socket, session));
});

// ---- the connector

function isYapYeti(header) {
  const expected = Buffer.from(`Bearer ${CONNECTOR_TOKEN}`);
  const given = Buffer.from(String(header ?? ''));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const connectorServer = serve((req, res) => {
  req.resume();
  res.writeHead(req.url === '/health' ? 200 : 404).end();
});
const legSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

connectorServer.on('upgrade', (req, tcp, head) => {
  if (isUpgradeCut(req, tcp)) return;
  if (!isYapYeti(req.headers.authorization)) {
    logStranger('connector refused: wrong token');
    return refuse(tcp, '401 Unauthorized');
  }
  if (!URL.canParse(req.url, 'http://connector')) return refuse(tcp, '400 Bad Request');
  const { pathname, searchParams } = new URL(req.url, 'http://connector');
  if (pathname !== '/call') return refuse(tcp, '404 Not Found');
  const sessionId = searchParams.get('callId') ?? '';
  const direction = searchParams.get('direction');
  if (!ID.test(sessionId) || !['incoming', 'outgoing'].includes(direction)) return refuse(tcp, '400 Bad Request');
  if (stopping || !line.expects(direction)) {
    log(`connector refused: nobody here asked for that ${direction} call`);
    return refuse(tcp, '503 Service Unavailable');
  }
  legSockets.handleUpgrade(req, tcp, head, (socket) => {
    watch(socket, PING_INTERVAL_MS);
    line.addLeg(sessionId, direction, socket);
  });
});

// ---- start and stop

setInterval(() => sessions.sweep(), Math.min(30_000, SESSION_MS / 4)).unref();

pageServer.listen(PORT, HOST, () => {
  log(`page on port ${pageServer.address().port}, for ${ORIGIN}`);
  connectorServer.listen(CONNECTOR_PORT, HOST, () => log(`connector on port ${connectorServer.address().port}`));
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    stopping = true;
    pageServer.close();
    connectorServer.close();
    line.stop();
    // YapYeti closes each socket when its call has ended.
    setInterval(() => !legSockets.clients.size && process.exit(), 50);
    setTimeout(() => process.exit(), STOP_TIMEOUT_MS);
  });
}
