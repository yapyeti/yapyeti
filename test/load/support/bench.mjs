// Loaded before the API: `node --import ./test/load/support/bench.mjs dist/main.js`.
// It puts the simulated WhatsApp (and the simulated calls, when the branch has them) under the real API, and answers
// about the process on BENCH_PORT:
//   GET  /bench                         { bench: true, port }: the load starts only against the server that answers this
//   GET  /stats                         memory, descriptors, handles and pauses of the event loop since the last /stats
//   GET  /sockets                       the WhatsApp sockets opened so far, in order, and if each one is still open
//   POST /emit { socket, event, data }  raises a Baileys event on one of them, such as messages.upsert
//   POST /drop { socket, statusCode }   ends one of them the way Baileys does when WhatsApp hangs up
//   GET  /sent                          stanzas sent in the last second, or since /keep
//   POST /keep { keep }                 stops or resumes the forgetting of stanzas
//   POST /exit { signal? }              ends the process; the container starts it again
//   POST /files { folder }              what the API has written in a folder: path, size and first bytes of each file
//   *    /inside                        an address that no request of a customer should reach; /inside/hits counts them
//   *    /voip/…                        passed on to the control server of the simulated calls
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const WHATSAPP_PORT = (process.env.SIMULATED_WHATSAPP_PORT ??= '18091');
const VOIP_PORT = (process.env.SIMULATED_VOIP_PORT ??= '18092');
const VOIP = new URL('../../support/simulated-voip.mjs', import.meta.url);

await import(new URL('../../support/simulated-whatsapp.mjs', import.meta.url).href);
const hasCalls = existsSync(VOIP);
if (hasCalls) await import(VOIP.href);

/**
 * The simulated WhatsApp says that it is connected after 50 ms. The API reads its database before it starts to listen,
 * so with many instances at once it would miss it, and they would stay connecting for ever.
 */
function connectWhenHeard({ ev }) {
  const { emit, process: listen } = ev;
  const isOpen = (event, data) => event === 'connection.update' && data.connection === 'open';
  let held;
  ev.emit = (event, data) => (isOpen(event, data) ? !!(held = data) : emit(event, data));
  ev.process = (handler) => {
    const stop = listen(handler);
    ev.emit = emit;
    ev.process = listen;
    if (held) emit('connection.update', held);
    return stop;
  };
}

// In the order they were opened. A closed one leaves its place empty: kept here, it would look like a leak of the API.
const sockets = [];
const openSocket = (index) => {
  const socket = sockets.at(index);
  if (!socket) throw new Error(`The socket ${index} is closed`);
  return socket;
};
let delivered = 0;
const { open } = globalThis.simulatedWhatsApp;
globalThis.simulatedWhatsApp.open = (...args) => {
  const socket = open(...args);
  connectWhenHeard(socket);
  const index = sockets.push(socket) - 1;
  socket.ev.on('connection.update', ({ connection }) => {
    if (connection === 'close') sockets[index] = undefined;
  });
  // The simulated WhatsApp answers every message that it could read.
  socket.ws.on('CB:ack,class:message', () => delivered++);
  return socket;
};

// The simulated WhatsApp keeps every stanza for the tests that read them. Under load they would look like a leak of the
// API, so they are forgotten.
let keepsSent = false;
const whatsapp = (path, body) =>
  fetch(`http://127.0.0.1:${WHATSAPP_PORT}/${path}`, body && { method: 'POST', body: JSON.stringify(body) });
setInterval(() => {
  if (!keepsSent) whatsapp('reset', {}).catch(() => undefined);
}, 1_000).unref();

const pauses = monitorEventLoopDelay({ resolution: 10 });
pauses.enable();

let rssPeak = 0;
setInterval(() => (rssPeak = Math.max(rssPeak, process.memoryUsage.rss())), 100).unref();

function stats() {
  const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
  const answer = {
    at: Date.now(),
    uptimeSeconds: process.uptime(),
    rss,
    rssPeak: Math.max(rssPeak, rss),
    delivered,
    heapUsed,
    external,
    arrayBuffers,
    descriptors: existsSync('/proc/self/fd') ? readdirSync('/proc/self/fd').length : undefined,
    handles: process.getActiveResourcesInfo().length,
    cpuMicros: process.cpuUsage().user + process.cpuUsage().system,
    loopP99Ms: pauses.percentile(99) / 1e6,
    loopMaxMs: pauses.max / 1e6,
  };
  pauses.reset();
  rssPeak = 0;
  return answer;
}

const calls = async (req, body) => {
  const answer = await fetch(`http://127.0.0.1:${VOIP_PORT}${req.url.replace('/voip', '')}`, {
    method: req.method,
    body: req.method === 'POST' ? JSON.stringify(body) : undefined,
  });
  return answer.json();
};

const files = (folder) =>
  (existsSync(folder) ? readdirSync(folder, { recursive: true }) : [])
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => ({ path, bytes: statSync(path).size, head: readFileSync(path).subarray(0, 64).toString('base64') }));

let insideHits = 0;

const routes = {
  'GET /bench': () => ({ bench: true, calls: hasCalls, port: process.env.SERVER_PORT }),
  'GET /stats': stats,
  'GET /sockets': () => sockets.map((socket) => ({ isOpen: !!socket?.ws.isOpen })),
  'POST /emit': ({ socket, event, data }) => void openSocket(socket).ev.emit(event, data),
  'POST /drop': ({ socket, statusCode }) => {
    openSocket(socket).end(Object.assign(new Error('Dropped by the bench'), { output: { statusCode } }));
  },
  'POST /files': ({ folder }) => files(folder),
  'GET /inside/hits': () => ({ hits: insideHits }),
  'GET /sent': async () => (await whatsapp('sent')).json(),
  'POST /keep': ({ keep }) => void (keepsSent = keep),
  'POST /exit': ({ signal = 'SIGKILL' }) => void setTimeout(() => process.kill(process.pid, signal), 50),
};

http
  .createServer(async (req, res) => {
    if (req.url === '/inside') {
      insideHits++;
      return res.end('inside');
    }
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {};
    const run = hasCalls && req.url.startsWith('/voip/') ? () => calls(req, body) : routes[`${req.method} ${req.url}`];
    res.setHeader('content-type', 'application/json');
    try {
      if (!run) res.statusCode = 404;
      res.end(JSON.stringify((await run?.(body)) ?? {}));
    } catch (error) {
      res.writeHead(500).end(JSON.stringify({ error: String(error) }));
    }
  })
  .listen(Number(process.env.BENCH_PORT ?? 18090), '0.0.0.0')
  .unref();
