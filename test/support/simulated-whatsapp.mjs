// Simulated WhatsApp transport, for tests only: `node --import ./test/support/simulated-whatsapp.mjs dist/main.js`.
// The real Baileys builds and parses every stanza; only its WebSocket is replaced, so nothing leaves this machine.
// A control server (SIMULATED_WHATSAPP_PORT, loopback) lets a test script the answers and read what was sent:
//   POST /reply  { match: '<text in the stanza>', node, times? }  answer the matching query with this node
//   POST /emit   { event, data }                                  raise a Baileys event, such as messages.upsert
//   POST /receive { tag, attrs, content }                         a stanza that WhatsApp sends on its own, for Baileys to read
//   GET  /sent                                                    stanzas sent since the last /reset
//   POST /graphql { match, body }                                answer the matching catalog request (HTTP) with this body
//   GET  /requests                                                catalog requests since the last /reset
//   POST /unlink                                                  the next connection waits for a phone, with a QR
//   POST /link                                                    a phone reads that QR: the connection opens
//   POST /reset
// With SIMULATED_WHATSAPP_PHONE=unlinked, a new account shows a QR code and waits, as the real one:
//   POST /scan                                                    the phone reads the code, or types the one of eight letters
// Media uploads go to this server too, which gives them back to whoever downloads them:
//   GET  /media<directPath>                                       a file as it was uploaded, since the last /reset
import http from 'node:http';
import { registerHooks } from 'node:module';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

const OPEN = { connection: 'open', receivedPendingNotifications: true };
const ME = { id: '34600000000:1@s.whatsapp.net', lid: '100000000000001:1@lid', name: 'Simulated' };
const lib = new URL('../../node_modules/baileys/lib/', import.meta.url);
let replaced = 0;

// Without this it fails in silence: the hooks know their files by path, and Node gives those of a linked package the
// path of their real folder. Files and catalogs would go to the real servers, and no account would connect.
const notInPlace = (why) =>
  new Error(
    `The simulated WhatsApp is not in place, and the API would reach the real servers: ${why}. ` +
      `It only replaces the Baileys of ${fileURLToPath(lib)}, which cannot be a link. If node_modules is one, remove the ` +
      'link before npm ci, which would empty the folder that it points to.',
  );

registerHooks({
  load(url, context, nextLoad) {
    if (url.includes('/baileys/lib/') && !url.startsWith(lib.href)) throw notInPlace(`it loads ${fileURLToPath(url)}`);
    const loaded = nextLoad(url, context);
    // Media goes to the control server over plain http.
    if (url === new URL('Utils/messages-media.js', lib).href) {
      const start = 'let current = new URL(url.toString()';
      const here = `http://127.0.0.1:${process.env.SIMULATED_WHATSAPP_PORT}/media`;
      const source = loaded.source.toString().replace('`https://${hostname}', '`http://${hostname}');
      if (source.split(start).length !== 3) throw new Error('The downloads of Baileys would reach the real servers');
      replaced++;
      return { ...loaded, source: source.replaceAll(start, `${start}.replace('https://mmg.whatsapp.net', '${here}')`) };
    }
    // So do the catalog queries, which would otherwise leave for Facebook and WhatsApp.
    if (url === new URL('Socket/business-graphql.js', lib).href) {
      const source = loaded.source
        .toString()
        .replaceAll(/'https:\/\/(graph\.\w+\.com)/g, `'http://127.0.0.1:${process.env.SIMULATED_WHATSAPP_PORT}/$1`);
      if (source.split(`127.0.0.1:${process.env.SIMULATED_WHATSAPP_PORT}/graph.`).length !== 3 || source.includes("'https://graph.")) {
        throw new Error('The catalog requests of Baileys would reach the real servers');
      }
      replaced++;
      return { ...loaded, source };
    }
    if (url !== new URL('index.js', lib).href) return loaded;
    const start = 'export default makeWASocket;';
    if (!loaded.source.includes(start)) throw notInPlace('Baileys no longer gives its sockets in the way replaced here');
    const source = loaded.source.toString().replace(
      start,
      'export default (config) => globalThis.simulatedWhatsApp.open(makeWASocket, config);',
    );
    replaced++;
    return { ...loaded, source };
  },
});

const { WebSocketClient } = await import(new URL('Socket/Client/websocket.js', lib).href);
const { decodeBinaryNode } = await import(new URL('WABinary/index.js', lib).href);
await import(new URL('index.js', lib).href);
if (replaced < 3) throw notInPlace(`only ${replaced} of the 3 files of Baileys to replace were found`);

// Only the last socket: with a list of all of them, the closed ones would look like a leak of the API.
const state = { socket: undefined, replies: [], sent: [], graphql: [], requests: [], files: {}, isLinked: true };

// Buffers travel as text in the control server; stanza content is either children or bytes.
const readable = (node) => ({
  tag: node.tag,
  attrs: node.attrs,
  ...(Array.isArray(node.content)
    ? { content: node.content.map(readable) }
    : node.content
      ? { content: Buffer.from(node.content).toString('utf8') }
      : {}),
});
const wire = (node) => ({
  tag: node.tag,
  attrs: node.attrs ?? {},
  ...(Array.isArray(node.content)
    ? { content: node.content.map(wire) }
    : node.base64
      ? { content: Buffer.from(node.base64, 'base64') }
      : node.content
        ? { content: Buffer.from(node.content) }
        : {}),
});

function usyncAnswer(node) {
  const query = node.content.find(({ tag }) => tag === 'usync');
  const list = query.content.find(({ tag }) => tag === 'list');
  const users = (list.content ?? []).map((user) => {
    const phone = user.content?.find?.(({ tag }) => tag === 'contact')?.content?.toString().replace('+', '');
    return {
      tag: 'user',
      attrs: { jid: user.attrs.jid ?? `${phone}@s.whatsapp.net` },
      content: [
        { tag: 'contact', attrs: { type: phone?.endsWith('404') ? 'out' : 'in' } },
        { tag: 'devices', attrs: {}, content: [{ tag: 'device-list', attrs: {}, content: [] }] },
      ],
    };
  });
  return [{ tag: 'usync', attrs: {}, content: [{ tag: 'list', attrs: {}, content: users }] }];
}

const mediaServers = (node) => ({
  tag: 'iq',
  attrs: { type: 'result', from: node.attrs.to, id: node.attrs.id },
  content: [
    {
      tag: 'media_conn',
      attrs: { auth: 'simulated', ttl: '3600', max_buckets: '12' },
      content: [
        { tag: 'host', attrs: { hostname: `127.0.0.1:${process.env.SIMULATED_WHATSAPP_PORT}`, maxContentLengthBytes: '0' } },
      ],
    },
  ],
});

// The token of the own catalog: a request, a code that WhatsApp pushes apart, and its exchange.
function businessToken(ws, node) {
  const result = (...content) => ({ tag: 'iq', attrs: { type: 'result', from: node.attrs.to, id: node.attrs.id }, content });
  if (node.attrs.smax_id === '104') {
    return result(
      { tag: 'access_token', attrs: {}, content: Buffer.from('simulated-token') },
      { tag: 'business_person', attrs: { id: '1' } },
    );
  }
  const code = { tag: 'wa_ad_account_nonce', attrs: {}, content: Buffer.from('simulated-code') };
  setTimeout(() => {
    receive(ws, { tag: 'notification', attrs: { type: 'business', from: node.attrs.to, id: 'NONCE' }, content: [code] });
  }, 20);
  return result({ tag: 'result', attrs: { status: 'Success' } });
}

function answer(node, ws) {
  const text = JSON.stringify(readable(node));
  const index = state.replies.findIndex(({ match }) => text.includes(match));
  if (index >= 0) {
    const reply = state.replies[index];
    if (reply.times && --reply.times === 0) state.replies.splice(index, 1);
    if (reply.silent) return undefined;
    const scripted = wire(reply.node);
    return { ...scripted, attrs: { from: node.attrs.to, ...scripted.attrs, id: node.attrs.id } };
  }
  if (node.tag === 'iq' && node.attrs.xmlns === 'w:m') return mediaServers(node);
  if (node.tag === 'iq' && ['104', '118'].includes(node.attrs.smax_id)) return businessToken(ws, node);
  if (node.tag === 'iq') {
    const content = node.attrs.xmlns === 'usync' ? usyncAnswer(node) : [];
    return { tag: 'iq', attrs: { type: 'result', from: node.attrs.to, id: node.attrs.id }, content };
  }
  if (node.tag === 'message') {
    return { tag: 'ack', attrs: { class: 'message', from: node.attrs.to, id: node.attrs.id, server_id: '101' } };
  }
}

// Same events, in the same order, as Baileys raises for a received frame.
function receive(ws, frame) {
  ws.emit('frame', frame);
  ws.emit(`TAG:${frame.attrs.id}`, frame);
  const child = Array.isArray(frame.content) ? frame.content[0]?.tag : '';
  for (const [key, value] of Object.entries(frame.attrs)) {
    ws.emit(`CB:${frame.tag},${key}:${value},${child}`, frame);
    ws.emit(`CB:${frame.tag},${key}:${value}`, frame);
    ws.emit(`CB:${frame.tag},${key}`, frame);
  }
  ws.emit(`CB:${frame.tag},,${child}`, frame);
  ws.emit(`CB:${frame.tag}`, frame);
}

WebSocketClient.prototype.connect = function connect() {
  this.socket = { readyState: 1 };
};
WebSocketClient.prototype.close = async function close() {
  this.socket = null;
};
WebSocketClient.prototype.send = function send(data, done) {
  // Without a handshake Baileys sends plain frames: the 4-byte protocol header (first frame only), the
  // 3-byte length and the encoded node.
  const bytes = Buffer.from(data);
  const frame = bytes.subarray(0, 2).toString() === 'WA' ? bytes.subarray(4) : bytes;
  done?.();
  Promise.resolve(decodeBinaryNode(frame.subarray(3)))
    .then((node) => {
      state.sent.push(readable(node));
      const reply = answer(node, this);
      if (reply) setImmediate(() => receive(this, reply));
    })
    .catch((error) => state.sent.push({ undecoded: String(error) }));
  return true;
};

const LINKED = { me: ME, registered: true, accountSyncCounter: 1 };

globalThis.simulatedWhatsApp = {
  open(makeWASocket, config) {
    const { creds } = config.auth;
    const { isLinked } = state;
    const isNewAccount = process.env.SIMULATED_WHATSAPP_PHONE === 'unlinked' && !creds.registered;
    // After /unlink, also an account that had a phone waits for one.
    if (!isLinked) Object.assign(creds, LINKED, { me: undefined, registered: false });
    else if (!isNewAccount) Object.assign(creds, LINKED);
    const socket = makeWASocket({ ...config, defaultQueryTimeoutMs: 2_000 });
    const previous = process.env.SIMULATED_WHATSAPP_PHONE === 'unlinked' ? state.socket : undefined;
    state.socket = socket;
    // When an account is taken out, what the test does next is on the one that is left.
    if (previous) {
      socket.ev.on('connection.update', ({ connection }) => {
        if (connection === 'close' && state.socket === socket) state.socket = previous;
      });
    }
    let first = OPEN;
    if (!isLinked) first = { connection: 'connecting', qr: 'simulated-qr' };
    else if (isNewAccount) first = { qr: '2@simulated,code' };
    setTimeout(() => socket.ev.emit('connection.update', first), 50);
    state.scan = () => {
      socket.ev.emit('creds.update', Object.assign(creds, LINKED, { pairingCode: undefined }));
      socket.ev.emit('connection.update', OPEN);
    };
    return socket;
  },
};

function link() {
  state.isLinked = true;
  Object.assign(state.socket.authState.creds, { me: ME, registered: true });
  state.socket.ev.emit('connection.update', OPEN);
}

const routes = {
  'POST /reply': (body) => void state.replies.unshift(body),
  'POST /emit': ({ event, data }) => void state.socket.ev.emit(event, data),
  'POST /unlink': () => void (state.isLinked = false),
  'POST /link': link,
  'POST /receive': (node) => receive(state.socket.ws, wire(node)),
  'POST /graphql': (body) => void state.graphql.unshift(body),
  'POST /scan': () => void state.scan(),
  'POST /reset': () => void Object.assign(state, { replies: [], sent: [], graphql: [], requests: [], files: {} }),
  'GET /sent': () => state.sent,
  'GET /requests': () => state.requests,
};

function catalogRequest(url, body) {
  state.requests.push({ url, body });
  const text = JSON.stringify(body);
  return state.graphql.find(({ match }) => text.includes(match))?.body ?? { data: {} };
}

if (process.env.SIMULATED_WHATSAPP_PORT) {
  http
    .createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url.includes('?auth=')) {
        const path = req.url.split('?')[0];
        state.files[path] = await buffer(req);
        return res.end(JSON.stringify({ url: `https://mmg.whatsapp.net${path}`, direct_path: path, handle: 'simulated' }));
      }
      if (req.url.startsWith('/media/')) {
        const file = state.files[req.url.slice('/media'.length)];
        res.statusCode = file ? 200 : 404;
        return res.end(file);
      }
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = text ? JSON.parse(text) : {};
      const result = req.url.startsWith('/graph.') ? catalogRequest(req.url.slice(1), body) : routes[`${req.method} ${req.url}`]?.(body);
      res.end(JSON.stringify(result ?? { ok: true }));
    })
    .listen(Number(process.env.SIMULATED_WHATSAPP_PORT), '127.0.0.1')
    .unref();
}
