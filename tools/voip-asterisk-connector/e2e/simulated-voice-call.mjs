// The WhatsApp side of a call, for tests only: `node --import .../simulated-whatsapp.mjs --import <this file> dist/main.js`.
// Only the call manager of baileys-voip is replaced; its audio player and everything in YapYeti are the real ones.
// The other person is answered after a second, speaks a tone of 440 Hz and stores what they hear in SIMULATED_CALL_DIR.
import { EventEmitter } from 'node:events';
import { createWriteStream, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { tone } from './tones.mjs';

const FRAME_MS = 60;
const voip = import.meta.resolve('baileys-voip');

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== voip) return loaded;
    const source = loaded.source.toString().replace('createCallManager, ', '');
    return { ...loaded, source: `${source}\nexport const createCallManager = () => globalThis.simulatedCalls;` };
  },
});

let made = 0;

class SimulatedCall extends EventEmitter {
  constructor(peer) {
    super();
    this.id = `SIMULATED${++made}`;
    this.peer = peer;
    this.state = { status: 'ringing' };
    this.voice = new Readable({ read: () => undefined });
    this.receiver = { subscribe: () => this.voice };
    this.clock = []; // when each byte was heard, as in the phones: [time, bytes]
    this.heardBytes = 0;
    this.file = join(process.env.SIMULATED_CALL_DIR, `whatsapp-${made}`);
    this.heard = createWriteStream(`${this.file}.pcm`);
  }

  get status() {
    return this.state.status;
  }

  change(to) {
    const from = this.state;
    this.state = to;
    this.emit('stateChange', from, to);
  }

  answer() {
    if (this.status === 'ended') return;
    this.change({ status: 'active' });
    const startedAt = performance.now();
    let sentMs = 0;
    this.speaking = setInterval(() => {
      for (; sentMs < performance.now() - startedAt; sentMs += FRAME_MS) this.voice.push(tone(440, FRAME_MS, sentMs));
    }, 10);
  }

  subscribe(player) {
    return player.subscribe({
      ready: () => this.status === 'active',
      writeFrame: (frame) => {
        this.heard.write(Buffer.from(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength)));
        this.clock.push([Date.now(), (this.heardBytes += frame.byteLength)]);
      },
    });
  }

  stats() {
    return {};
  }

  async hangup() {
    if (this.status === 'ended') return;
    clearInterval(this.speaking);
    this.voice.push(null);
    this.heard.end();
    writeFileSync(`${this.file}.json`, JSON.stringify({ clock: this.clock }));
    this.change({ status: 'ended', endReason: { by: 'local', reason: 'hangup' } });
  }
}

globalThis.simulatedCalls = Object.assign(new EventEmitter(), {
  ringing: new Map(),
  async place(jid) {
    const call = new SimulatedCall(jid);
    setTimeout(() => call.answer(), 1_000);
    return call;
  },
  destroy: async () => undefined,
});
