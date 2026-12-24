// The smallest useful voice connector: it says back what it hears, one second later.
// Copy it and put your voice provider where the comments say. The contract is docs/voice/connector-protocol.md.
//
//   CONNECTOR_TOKEN=<token> PORT=8096 node connector.mjs
//
// Say DEMO_COMMANDS=true to try the control messages: it asks for a transfer and tones, and hangs up when
// the transfer fails.
import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';

import { WebSocketServer } from 'ws';

const { CONNECTOR_TOKEN, HOST = '127.0.0.1', PORT = '8096', DEMO_COMMANDS } = process.env;
if (!CONNECTOR_TOKEN) throw new Error('Set CONNECTOR_TOKEN');
const PING_INTERVAL_MS = Number(process.env.PING_INTERVAL_MS || 15_000);
// With another, the second ping can go before the answer to the first one, and every call would end.
if (!(PING_INTERVAL_MS >= 100 && PING_INTERVAL_MS <= 600_000))
  throw new Error('PING_INTERVAL_MS must be a number of milliseconds from 100 to 600000');
const DELAY_MS = 1_000;

const log = (session, text) => console.log(`[${session}] ${text}`);

function authorized(req) {
  const expected = Buffer.from(`Bearer ${CONNECTOR_TOKEN}`);
  const given = Buffer.from(req.headers.authorization ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * YapYeti can disappear without closing the socket: its machine goes off, or the network is cut. If it does not answer
 * a ping before the next one, the socket is cut, and `close` ends the call on this side too.
 */
function watch(socket, session) {
  let alive = true;
  const pings = setInterval(() => {
    if (!alive) {
      log(session, 'YapYeti does not answer');
      return socket.terminate();
    }
    alive = false;
    socket.ping();
  }, PING_INTERVAL_MS);
  socket.on('pong', () => (alive = true));
  socket.on('close', () => clearInterval(pings));
}

function takeCall(socket, session) {
  const timers = new Set();
  let heard = 0;
  const say = (message) => socket.send(JSON.stringify({ v: 1, ...message }));

  const onControl = {
    // The phone is still ringing. `peer` says who it is, if the instance allows it.
    start: ({ direction }) => log(session, `start ${direction}`),
    // Somebody picked up: this is the moment to greet.
    answered: () => {
      log(session, 'answered');
      if (!DEMO_COMMANDS) return;
      say({ type: 'transfer', id: 't1', target: { type: 'phone', number: '15550100001' } });
      say({ type: 'dtmf', digits: '1#' });
    },
    ended: ({ by, reason }) => log(session, `ended by ${by}${reason ? ` (${reason})` : ''}`),
    transfer_status: ({ id, status, reason }) => {
      log(session, `transfer ${id} ${status} ${reason ?? ''}`);
      // Hanging up earlier would abandon the transfer. After `completed` it is YapYeti who closes.
      if (!DEMO_COMMANDS || status !== 'failed') return;
      say({ type: 'clear' });
      say({ type: 'hangup', reason: 'demo finished' });
    },
    error: ({ request, code }) => log(session, `${request} ${code}`),
  };

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      // PCM s16le, 16 kHz, mono. Send it to your provider, and send what it answers with socket.send(pcm).
      heard += data.length;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (socket.readyState === socket.OPEN) socket.send(data);
      }, DELAY_MS);
      timers.add(timer);
      return;
    }
    try {
      const message = JSON.parse(data.toString());
      // Messages you do not know must be ignored: version 1 can get new ones.
      if (message?.v === 1 && Object.hasOwn(onControl, message.type)) onControl[message.type](message);
    } catch {
      // One bad message must not end the other calls.
      log(session, 'message ignored');
    }
  });
  socket.on('close', () => {
    timers.forEach(clearTimeout);
    log(session, `closed after hearing ${heard} bytes`);
  });
  socket.on('error', () => log(session, 'socket error'));
}

const server = http.createServer((_req, res) => res.writeHead(404).end());
const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on('upgrade', (req, tcp, head) => {
  tcp.on('error', () => tcp.destroy());
  if (!authorized(req)) {
    // Closed on both sides, or a stranger could keep connections open for ever.
    tcp.once('finish', () => tcp.destroy());
    return tcp.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  }
  // Accepting means "I can speak". Get your provider ready before this line, or answer 503 if it is not.
  const session = new URLSearchParams(req.url.split('?')[1]).get('callId')?.replace(/[^\w-]/g, '');
  sockets.handleUpgrade(req, tcp, head, (socket) => {
    watch(socket, session);
    takeCall(socket, session);
  });
});

server.listen(Number(PORT), HOST, () => console.log(`connector on port ${server.address().port}`));
