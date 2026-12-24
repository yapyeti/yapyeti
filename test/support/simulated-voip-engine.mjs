// The module that simulated-voip.mjs puts in place of baileys-voip.
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import { PassThrough } from 'node:stream';

export * from 'baileys-voip';

const managers = [];
const calls = new Map();

class SimulatedCall extends EventEmitter {
  voice = new PassThrough();
  receiver = { subscribe: () => this.voice };
  heardBytes = 0;

  constructor(id, manager, direction, peer, status) {
    super();
    Object.assign(this, { id, manager, direction, peer, state: { status } });
    calls.set(id, this);
  }
  get status() {
    return this.state.status;
  }
  move(status, endReason) {
    if (this.status === 'ended') return;
    const from = this.state;
    this.state = { status, endReason };
    this.emit('stateChange', from, this.state);
  }
  subscribe(player) {
    player.subscribe({
      ready: () => this.status === 'active',
      // Only sound counts: the player also sends the silences.
      writeFrame: (frame) => (this.heardBytes += frame.filter((sample) => sample).length * 2),
    });
  }
  stats = () => ({});
  hangup = async () => this.move('ended', { by: 'local' });
}

export function createCallManager(sock) {
  const index = managers.length;
  const manager = Object.assign(new EventEmitter(), {
    sock,
    ringing: new Map(),
    place: async (jid) => new SimulatedCall(`PLACED${calls.size + 1}`, index, 'outgoing', jid, 'offering'),
    destroy: async () => undefined,
  });
  managers.push(manager);
  return manager;
}

const routes = {
  'GET /managers': () => managers.length,
  'GET /calls': () =>
    [...calls.values()].map(({ id, manager, direction, peer, state, heardBytes }) => ({
      id, manager, direction, peer, ...state, heardBytes,
    })),
  'POST /ring': ({ manager, id, from }) => {
    const { ringing } = managers[manager];
    const accept = async () => {
      ringing.delete(id);
      const call = new SimulatedCall(id, manager, 'incoming', from, 'connecting');
      setTimeout(() => call.move('active'), 50);
      return call;
    };
    const incoming = { id, from, caller: from, name: 'Ana', isVideo: false, isGroup: false, accept, reject: async () => ringing.delete(id) };
    ringing.set(id, incoming);
    managers[manager].emit('incoming', incoming);
  },
  'POST /miss': ({ manager, id, from, timestamp = Math.floor(Date.now() / 1000), offline }) => {
    const { ringing, sock } = managers[manager];
    const terminate = { tag: 'terminate', attrs: { 'call-id': id, 'call-creator': from, reason: 'timeout' } };
    sock.ws.emit('CB:call', { tag: 'call', attrs: { id: `END${id}`, from, t: String(timestamp) }, content: [terminate] });
    // As the real one: it says nothing of the end of a call whose offer it did not see.
    if (ringing.delete(id) || offline) managers[manager].emit('missed', id, offline ? 'offline' : 'timeout', { from, timestamp });
  },
  'POST /answer': ({ id }) => calls.get(id).move('active'),
  'POST /reject': ({ id }) => calls.get(id).move('ended', { by: 'peer', reason: 'declined' }),
  'POST /speak': ({ id, ms }) => void calls.get(id).voice.write(Buffer.alloc(ms * 32, 0x11)),
  'POST /hangup': ({ id }) => calls.get(id).move('ended', { by: 'peer', reason: 'terminate' }),
};

const server = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const result = routes[`${req.method} ${req.url}`](text ? JSON.parse(text) : {});
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(result ?? { ok: true }));
});
server.listen(Number(process.env.SIMULATED_VOIP_PORT), '127.0.0.1').unref();
await once(server, 'listening');
