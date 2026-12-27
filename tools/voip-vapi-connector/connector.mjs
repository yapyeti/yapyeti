// Connects WhatsApp calls from YapYeti to a Vapi assistant (docs/voice/connector-protocol.md, version 1).
//
// For each call YapYeti opens one WebSocket here. The connector creates a Vapi call with the `vapi.websocket`
// transport (https://docs.vapi.ai/calls/websocket-transport) and joins the two sockets once the call is answered.
// Both speak s16le, 16 kHz, mono, so the audio goes through untouched.
//
// Environment: CONNECTOR_TOKEN, VAPI_API_KEY, VAPI_ASSISTANT_ID, VAPI_URL, PORT, PING_INTERVAL_MS.
// The key, the address of the Vapi socket and phone numbers are never logged.

import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';

import { WebSocket, WebSocketServer } from 'ws';

const SAMPLE_RATE = 16_000;
const BYTES_PER_MS = 32; // s16le, 16 kHz, mono
const BLOCK_BYTES = 60 * BYTES_PER_MS; // the longest block YapYeti asks for
const MAX_MESSAGE_BYTES = 64 * 1_024;
const MAX_VAPI_MESSAGE_BYTES = 16 * 1_024 * 1_024;
const MAX_BACKLOG_BYTES = 3_000 * BYTES_PER_MS;
const MAX_WAITING_BYTES = 10_000 * BYTES_PER_MS; // caller audio kept while Vapi connects
const MAX_VOICE_BYTES = 300_000 * BYTES_PER_MS; // five minutes of agent voice sent ahead of time
const AHEAD_MS = 500; // YapYeti drops voice once 3 seconds are waiting
const CREATE_TIMEOUT_MS = 10_000;
const READY_TIMEOUT_MS = 4_000; // YapYeti waits 5 seconds for the socket by default
const CONNECT_TIMEOUT_MS = 5_000;
const CLOSE_TIMEOUT_MS = 1_000; // what YapYeti has to close its sockets when the connector stops
const STOP_TIMEOUT_MS = 17_000; // a creation and a release one after the other; Docker waits 20 (stop_grace_period)
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const env = (name, fallback) => {
  const value = process.env[name] || fallback;
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const CONNECTOR_TOKEN = env('CONNECTOR_TOKEN');
if (CONNECTOR_TOKEN.length < 16) throw new Error('CONNECTOR_TOKEN must have at least 16 characters');
const VAPI_API_KEY = env('VAPI_API_KEY');
const VAPI_ASSISTANT_ID = env('VAPI_ASSISTANT_ID');
const VAPI_URL = env('VAPI_URL', 'https://api.vapi.ai').replace(/\/+$/, '');
// fetch refuses such an address, and writes it whole in its error.
if (VAPI_URL.includes('@')) throw new Error('VAPI_URL must not carry a user or a password');
const PORT = Number(env('PORT', '8098'));
const PING_INTERVAL_MS = Number(process.env.PING_INTERVAL_MS || 15_000);
// With another, the second ping can go before the answer to the first one, and every call would end.
if (!(PING_INTERVAL_MS >= 100 && PING_INTERVAL_MS <= 600_000))
  throw new Error('PING_INTERVAL_MS must be a number of milliseconds from 100 to 600000');

const log = (callId, message) => console.log(`${new Date().toISOString()} [${callId ?? '-'}] ${message}`);

function authorized(header) {
  const expected = Buffer.from(`Bearer ${CONNECTOR_TOKEN}`);
  const given = Buffer.from(String(header ?? ''));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const parse = (data) => {
  try {
    return JSON.parse(data.toString()) ?? {};
  } catch {
    return {};
  }
};

let unfinished = 0; // calls being created and sockets open in Vapi: what has to end before the connector stops

/**
 * Creates the call in Vapi and returns the address of its audio. It is never cancelled: Vapi could have created the call
 * already, and without its address nobody could end it.
 */
async function createCall() {
  unfinished++;
  try {
    return await requestCall();
  } finally {
    unfinished--;
  }
}

async function requestCall() {
  const response = await fetch(`${VAPI_URL}/call`, {
    method: 'POST',
    headers: { authorization: `Bearer ${VAPI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      assistantId: VAPI_ASSISTANT_ID,
      transport: {
        provider: 'vapi.websocket',
        audioFormat: { format: 'pcm_s16le', container: 'raw', sampleRate: SAMPLE_RATE },
      },
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Vapi answered ${response.status} to the new call`);
  const url = (await response.json())?.transport?.websocketCallUrl;
  const secure = VAPI_URL.startsWith('https:');
  if (!URL.canParse(url) || new URL(url).protocol !== (secure ? 'wss:' : 'ws:')) {
    throw new Error('Vapi did not give the address of the audio');
  }
  return url;
}

function openVapi(url) {
  const vapi = new WebSocket(url, { handshakeTimeout: CONNECT_TIMEOUT_MS, maxPayload: MAX_VAPI_MESSAGE_BYTES });
  unfinished++;
  vapi.on('close', () => unfinished--); // it comes after an error too
  return vapi;
}

/** Ends a call in Vapi, also one that nobody joined yet. */
function release(url) {
  const vapi = openVapi(url);
  vapi.on('error', () => undefined);
  vapi.on('open', () => endCall(vapi));
}

function endCall(vapi) {
  if (vapi.readyState === WebSocket.OPEN) vapi.send(JSON.stringify({ type: 'end-call' }));
  vapi.close();
}

/** Sends the voice at the pace it is spoken: Vapi does not say how fast it sends. */
class Pacer {
  #send;
  #pieces = [];
  #timer;
  #playedAt = 0; // when YapYeti will have played what it has been sent
  #odd = Buffer.alloc(0); // half a sample, waiting for its other half
  #drained;
  #waitingBytes = 0;

  constructor(send) {
    this.#send = send;
  }

  /** Returns the bytes that did not fit. */
  push(data) {
    const pcm = this.#odd.length ? Buffer.concat([this.#odd, data]) : data;
    const whole = pcm.length - (pcm.length % 2);
    this.#odd = pcm.subarray(whole);
    if (this.#waitingBytes + whole > MAX_VOICE_BYTES) return whole;
    for (let at = 0; at < whole; at += BLOCK_BYTES)
      this.#pieces.push(pcm.subarray(at, Math.min(at + BLOCK_BYTES, whole)));
    this.#waitingBytes += whole;
    this.#flow();
    return 0;
  }

  /** Calls back once everything has been sent. */
  finish(drained) {
    this.#drained = drained;
    this.#flow();
  }

  stop() {
    clearTimeout(this.#timer);
    this.#pieces = [];
    this.#drained = undefined;
  }

  #flow() {
    clearTimeout(this.#timer);
    const now = performance.now();
    this.#playedAt = Math.max(this.#playedAt, now);
    while (this.#pieces.length && this.#playedAt - now < AHEAD_MS) {
      const piece = this.#pieces.shift();
      this.#waitingBytes -= piece.length;
      this.#playedAt += piece.length / BYTES_PER_MS;
      this.#send(piece);
    }
    if (this.#pieces.length) this.#timer = setTimeout(() => this.#flow(), this.#playedAt - now - AHEAD_MS + 10);
    else this.#drained?.();
  }
}

/**
 * YapYeti can disappear without closing the socket: its machine goes off, or the network is cut. If it does not answer
 * a ping before the next one, the socket is cut, and `close` ends the call on this side too.
 */
function watch(socket, callId) {
  let alive = true;
  const pings = setInterval(() => {
    if (!alive) {
      log(callId, 'YapYeti does not answer');
      return socket.terminate();
    }
    alive = false;
    socket.ping();
  }, PING_INTERVAL_MS);
  socket.on('pong', () => (alive = true));
  socket.on('close', () => clearInterval(pings));
}

/** Joins YapYeti's socket with Vapi. `created` is the address of a call made in advance, if there is one. */
function connect(socket, callId, created) {
  const stats = { in: 0, out: 0, droppedIn: 0, droppedOut: 0 };
  let answered = false;
  let closed = false;
  let vapi;
  let waiting = []; // caller audio from before Vapi was listening
  let waitingBytes = 0;

  const hangUp = (reason) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    log(callId, reason);
    socket.send(JSON.stringify({ v: 1, type: 'hangup', reason }));
    socket.close(1000);
  };

  const voice = new Pacer((pcm) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BACKLOG_BYTES) {
      stats.droppedOut += pcm.length;
      return;
    }
    stats.out += pcm.length;
    socket.send(pcm);
  });

  const sendToVapi = (pcm) => {
    if (vapi.bufferedAmount > MAX_BACKLOG_BYTES) stats.droppedIn += pcm.length;
    else vapi.send(pcm);
  };

  const listen = (pcm) => {
    stats.in += pcm.length;
    if (vapi?.readyState === WebSocket.OPEN) sendToVapi(pcm);
    else if (waitingBytes + pcm.length > MAX_WAITING_BYTES) stats.droppedIn += pcm.length;
    else {
      waiting.push(pcm);
      waitingBytes += pcm.length;
    }
  };

  const joinVapi = (url) => {
    vapi = openVapi(url);
    vapi.on('error', () => log(callId, 'the connection with Vapi failed')); // `close` always follows
    vapi.on('open', () => {
      if (closed) return endCall(vapi);
      log(callId, 'on the call with Vapi');
      waiting.forEach((pcm) => vapi.send(pcm));
      waiting = [];
    });
    vapi.on('message', (data, isBinary) => {
      if (!isBinary) return; // Vapi documents no message that a connector must act on
      stats.droppedOut += voice.push(data);
    });
    // The assistant hung up: its last words are said first.
    vapi.on('close', () => voice.finish(() => hangUp('Vapi ended the call')));
  };

  const answer = async () => {
    if (answered) return;
    answered = true;
    log(callId, 'answered');
    try {
      const url = created ?? (await createCall());
      if (closed) release(url);
      else joinVapi(url);
    } catch (error) {
      hangUp(error.message);
    }
  };

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      void answer(); // YapYeti sends no audio before the call is answered
      listen(data);
      return;
    }
    const message = parse(data);
    if (message.v === 1 && message.type === 'answered') void answer();
  });

  socket.on('error', () => undefined); // `close` always follows
  socket.on('close', () => {
    closed = true;
    voice.stop();
    log(
      callId,
      `ended: to Vapi ${stats.in} B (${stats.droppedIn} dropped), from Vapi ${stats.out} B (${stats.droppedOut} dropped)`,
    );
    if (vapi?.readyState === WebSocket.OPEN) endCall(vapi);
    if (!answered && created) release(created);
  });
}

const server = http.createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404).end();
});
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

const refuse = (sock, status) => {
  sock.once('finish', () => sock.destroy());
  sock.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

/** Checks the request. Returns the call, or the status to refuse it with. */
function readRequest(req) {
  if (!authorized(req.headers.authorization)) return { refused: '401 Unauthorized' };
  if (!URL.canParse(req.url, 'http://connector')) return { refused: '400 Bad Request' };
  const { pathname, searchParams } = new URL(req.url, 'http://connector');
  if (pathname !== '/call') return { refused: '404 Not Found' };
  const callId = searchParams.get('callId') ?? '';
  const direction = searchParams.get('direction') === 'outgoing' ? 'outgoing' : 'incoming';
  return ID.test(callId) ? { call: { callId, direction } } : { refused: '400 Bad Request' };
}

/** Waits for the call as long as YapYeti does. */
function inTime(creating, sock) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const giveUp = () => reject(new Error('YapYeti gave up'));
  const timer = setTimeout(() => reject(new Error('Vapi takes too long')), READY_TIMEOUT_MS);
  // Without reading, the end of the socket would go unnoticed.
  sock.on('end', giveUp).on('close', giveUp).resume();
  creating.then(resolve, reject);
  return promise.finally(() => {
    clearTimeout(timer);
    sock.off('end', giveUp).off('close', giveUp);
  });
}

let stopping = false;

server.on('upgrade', async (req, sock, head) => {
  sock.on('error', () => sock.destroy());
  const { call, refused } = readRequest(req);
  if (refused) {
    log(null, `refused: ${refused}`);
    return refuse(sock, refused);
  }

  // An incoming call is answered as soon as the socket opens, so Vapi has to be ready before. An outgoing one can ring
  // for long and end unanswered: its Vapi call, which costs money and may expire, is created when somebody answers.
  let created;
  if (call.direction === 'incoming') {
    const creating = createCall();
    try {
      created = await inTime(creating, sock);
    } catch (error) {
      creating.then(release, () => undefined);
      log(call.callId, `refused: ${error.message}`);
      return refuse(sock, '503 Service Unavailable');
    }
  }
  if (stopping) {
    if (created) release(created);
    return refuse(sock, '503 Service Unavailable');
  }
  let accepted = false;
  wss.handleUpgrade(req, sock, head, (socket) => {
    accepted = true;
    log(call.callId, `ready (${call.direction})`);
    watch(socket, call.callId);
    connect(socket, call.callId, created);
  });
  // Refused by `ws`: a socket that is gone, or a request that is not a WebSocket.
  if (!accepted && created) release(created);
});

server.listen(PORT, () => log(null, `listening on ${server.address().port}, Vapi at ${new URL(VAPI_URL).host}`));

// The Vapi calls end with the connector: hanging up in YapYeti sends each one its `end-call`. It waits for them, also
// for the ones still being created, because a call left behind keeps costing money.
process.once('SIGTERM', () => {
  stopping = true;
  server.close();
  wss.clients.forEach((socket) => socket.close(1001));
  setTimeout(() => wss.clients.forEach((socket) => socket.terminate()), CLOSE_TIMEOUT_MS);
  setInterval(() => !wss.clients.size && !unfinished && process.exit(), 50);
  setTimeout(() => {
    log(null, `stopped with ${unfinished} calls not ended in Vapi`);
    process.exit(1);
  }, STOP_TIMEOUT_MS);
});
