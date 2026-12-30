// A status that goes in two batches, and then retry requests for it, through the real Baileys:
//   node --import ./test/support/simulated-whatsapp.mjs test/support/status-retry.mjs
// Prints who was refused.
import makeWASocket, { generateMessageIDV2, useMultiFileAuthState } from 'baileys';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const contact = (n) => `${15550100000 + n}@s.whatsapp.net`;
const refused = [];
const logger = {
  level: 'silent',
  child: () => logger,
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  error: () => undefined,
  warn: (about, message) => {
    if (message === 'ignoring retry request from a non-recipient') refused.push(about.participant);
  },
};

const folder = await mkdtemp(join(tmpdir(), 'status-retry-'));
try {
  const { state } = await useMultiFileAuthState(folder);
  let text;
  let asked = 0;
  const socket = makeWASocket({
    auth: state,
    logger,
    getMessage: async () => {
      asked++;
      return text;
    },
  });
  await new Promise((resolve) =>
    socket.ev.on('connection.update', ({ connection }) => connection === 'open' && resolve()),
  );

  const id = generateMessageIDV2(socket.user.id);
  const audience = Array.from({ length: 12 }, (_, n) => contact(n + 1));
  for (const batch of [audience.slice(0, 10), audience.slice(10)]) {
    const sent = await socket.sendMessage('status@broadcast', { text: 'Open' }, { messageId: id, statusJidList: batch });
    text = sent.message;
  }

  // The first of the first batch, the one of the second and somebody who did not get it.
  const requesters = [audience[0], audience[11], contact(99)];
  for (const participant of requesters) {
    socket.ws.emit('CB:receipt', {
      tag: 'receipt',
      attrs: { id, from: 'status@broadcast', participant, type: 'retry', t: '1' },
      content: [
        { tag: 'retry', attrs: { id, count: '1', t: '1', v: '1' } },
        { tag: 'registration', attrs: {}, content: Buffer.from([0, 0, 0, 1]) },
      ],
    });
  }
  // Each request is answered on its own: wait until the outsider, who is always refused, has been.
  const deadline = Date.now() + 10_000;
  while (!refused.includes(contact(99)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 500));
  console.log(JSON.stringify({ asked, refused: refused.sort() }));
} finally {
  await rm(folder, { recursive: true, force: true });
}
process.exit(0);
