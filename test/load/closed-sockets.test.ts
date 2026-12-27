import { execFile } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `${port}`;
}

// The real Baileys over the simulated WhatsApp, as in the bench. `collected` is what the garbage collector could take.
const PRELUDE = `
  import makeWASocket, { initAuthCreds } from 'baileys';
  import { createCallManager } from 'baileys-voip';
  import P from 'pino';
  const connect = () => makeWASocket({
    logger: P({ level: 'silent' }),
    auth: { creds: initAuthCreds(), keys: { get: async () => ({}), set: async () => undefined } },
  });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const collected = async (reference) => {
    for (let i = 0; i < 80 && reference.deref(); i++) {
      await wait(100);
      gc();
    }
    return !reference.deref();
  };
  const say = (result) => { console.log(JSON.stringify(result)); process.exit(); };
`;

async function run(support: string, script: string) {
  const [whatsapp, voip, bench] = [await freePort(), await freePort(), await freePort()];
  const args = ['--expose-gc', '--import', support, '--input-type=module', '-e', PRELUDE + script];
  const env = { PATH: process.env.PATH, SIMULATED_WHATSAPP_PORT: whatsapp, SIMULATED_VOIP_PORT: voip, BENCH_PORT: bench };
  const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: root, env, timeout: 50_000 });
  return JSON.parse(stdout.trim().split('\n').at(-1));
}

// Kept by the bench, the closed sockets look like a leak of the API: 1 MB for each reconnection.
it('the simulated WhatsApp forgets a closed socket', { timeout: 60_000 }, async () => {
  const result = await run(
    './test/support/simulated-whatsapp.mjs',
    `const first = await (async () => {
       const socket = connect();
       await wait(200);
       await socket.end(new Error('closed'));
       return new WeakRef(socket);
     })();
     const second = connect();
     say({ closed: await collected(first), isOpen: second.ws.isOpen });`,
  );
  expect(result).toEqual({ closed: true, isOpen: true });
});

it('the simulated calls forget a destroyed engine, and its socket', { timeout: 60_000 }, async () => {
  const result = await run(
    './test/support/simulated-voip.mjs',
    `const create = () => { const socket = { ws: {} }; return { socket: new WeakRef(socket), manager: createCallManager(socket) }; };
     const kept = create();
     const socket = await (async () => { const { socket, manager } = create(); await manager.destroy(); return socket; })();
     const managers = await (await fetch('http://127.0.0.1:' + process.env.SIMULATED_VOIP_PORT + '/managers')).json();
     say({ destroyed: await collected(socket), other: !!kept.socket.deref(), managers });`,
  );
  // Both still count: the tests find an engine by its place.
  expect(result).toEqual({ destroyed: true, other: true, managers: 2 });
});

it('the bench forgets a dropped socket, and its place stays', { timeout: 60_000 }, async () => {
  const result = await run(
    './test/load/support/bench.mjs',
    `const bench = async (path, body) => {
       const answer = await fetch('http://127.0.0.1:' + process.env.BENCH_PORT + path, body && { method: 'POST', body: JSON.stringify(body) });
       return { status: answer.status, body: await answer.json() };
     };
     const first = new WeakRef(connect());
     const second = connect();
     await wait(200);
     const before = (await bench('/sockets')).body;
     await bench('/drop', { socket: 0, statusCode: 428 });
     const dropped = await collected(first);
     const again = await bench('/drop', { socket: 0, statusCode: 428 });
     say({ before, dropped, after: (await bench('/sockets')).body, again: again.status, isOpen: second.ws.isOpen });`,
  );
  const [open, closed] = [{ isOpen: true }, { isOpen: false }];
  expect(result).toEqual({ before: [open, open], dropped: true, after: [closed, open], again: 500, isOpen: true });
});
