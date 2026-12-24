import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';

/** Runs a voice connector as it is run in production, and calls it the way Evolution API does. */

export const TOKEN = 'connector-token-only-for-tests';

export interface Connector {
  port: number;
  logs: string[];
  /** With a virtual clock, lets this time pass. */
  advance(ms: number): Promise<void>;
  stop(): Promise<void>;
}

export async function startConnector(
  name: string,
  env: Record<string, string>,
  { virtualClock = false, file = 'connector.mjs', imports = [] as string[] } = {},
): Promise<Connector> {
  const loaded = [...(virtualClock ? ['virtual-clock.mjs'] : []), ...imports].flatMap((fixture) => [
    '--import',
    pathToFileURL(join(process.cwd(), 'test/fixtures', fixture)).href,
  ]);
  const child: ChildProcess = spawn(process.execPath, [...loaded, join(process.cwd(), 'tools', name, file)], {
    env: { PATH: process.env.PATH, CONNECTOR_TOKEN: TOKEN, PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe', ...(virtualClock ? (['ipc'] as const) : [])],
  });
  const logs: string[] = [];
  createInterface({ input: child.stderr }).on('line', (line) => logs.push(line));
  const lines = createInterface({ input: child.stdout });
  const port = await new Promise<number>((resolve, reject) => {
    // 'close' and not 'exit': by then everything it wrote has arrived.
    child.once('close', () => reject(new Error(`The connector did not start: ${logs.join('\n')}`)));
    lines.on('line', (line) => {
      logs.push(line);
      const listening = line.match(/(?:listening on|connector on port) (\d+)/);
      if (listening) resolve(Number(listening[1]));
    });
  });
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill();
    await once(child, 'exit');
  };
  const advance = async (ms: number) => {
    const done = once(child, 'message');
    child.send(ms);
    await done;
  };
  return { port, logs, advance, stop };
}

export interface CallOptions {
  direction?: 'incoming' | 'outgoing';
  token?: string;
  callId?: string;
  path?: string;
}

/** One call, seen from Evolution. */
export class Call {
  readonly audio: Buffer[] = [];
  readonly audioTimes: number[] = [];
  readonly messages: any[] = [];
  closed?: number;
  opened = false;
  refused?: number;

  readonly socket: WebSocket;

  constructor(connector: Connector, options: CallOptions = {}) {
    const { direction = 'incoming', token = TOKEN, callId = 'session-1', path = '/call' } = options;
    this.socket = new WebSocket(
      `ws://127.0.0.1:${connector.port}${path}?instance=instance-1&callId=${callId}&direction=${direction}`,
      { headers: token ? { authorization: `Bearer ${token}` } : {} },
    );
    this.socket.on('open', () => (this.opened = true));
    this.socket.on('unexpected-response', (request, response) => {
      this.refused = response.statusCode;
      request.destroy();
    });
    this.socket.on('error', () => undefined);
    this.socket.on('close', (code) => (this.closed = code));
    this.socket.on('message', (data: Buffer, isBinary) => {
      if (!isBinary) return this.messages.push(JSON.parse(data.toString()));
      this.audio.push(data);
      this.audioTimes.push(performance.now());
    });
  }

  send(message: object) {
    this.socket.send(JSON.stringify({ v: 1, ...message }));
  }

  get heard() {
    return Buffer.concat(this.audio);
  }
}

/** Waits until the other side has handled what this socket sent before, and what it wrote meanwhile has arrived. */
export async function handled(socket: WebSocket) {
  const pong = once(socket, 'pong');
  socket.ping();
  await pong;
  await nextTurn();
  await nextTurn();
}

/** Audio whose every sample is different from its neighbours, so a lost or moved one is noticed. */
export function pcm(ms: number, seed = 1): Buffer {
  const audio = Buffer.alloc(ms * 32);
  for (let i = 0; i < audio.length / 2; i++)
    audio.writeInt16LE(((i * 7_919 + seed * 104_729) % 65_536) - 32_768, i * 2);
  return audio;
}
