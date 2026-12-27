import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocket } from 'ws';

/** Runs the phone of the browser as in production, between a simulated API of YapYeti and simulated pages. */

export const TOKEN = 'connector-token-only-for-tests';
export const PASSWORD = 'password-only-for-tests';
export const KEY = 'instance-key-only-for-tests';
export const ORIGIN = 'https://phone.example.test';
export const NUMBER = '15550100000';

const usersFile = join(process.cwd(), 'tools/voip-browser-phone/users.mjs');
/** The value of PHONE_USERS for these names, all with the same password. */
export const usersOf = async (names: string[]): Promise<string> => {
  const { userLine } = await import(usersFile);
  return (await Promise.all(names.map((name) => userLine(name, PASSWORD)))).join(',');
};
const users = usersOf(['ana', 'leo']);

export interface Phone {
  url: string;
  connector: string;
  logs: string[];
  child: ChildProcess;
  stop(): Promise<void>;
}

export async function startPhone(env: Record<string, string> = {}): Promise<Phone> {
  const child = spawn(process.execPath, ['tools/voip-browser-phone/phone.mjs'], {
    env: {
      PATH: process.env.PATH,
      INSTANCE: 'support',
      INSTANCE_KEY: KEY,
      CONNECTOR_TOKEN: TOKEN,
      PHONE_USERS: await users,
      PHONE_URL: ORIGIN,
      TRUST_PROXY: 'false',
      PORT: '0',
      CONNECTOR_PORT: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs: string[] = [];
  createInterface({ input: child.stderr }).on('line', (line) => logs.push(line));
  const lines = createInterface({ input: child.stdout });
  await new Promise<void>((resolve, reject) => {
    child.once('close', () => reject(new Error(`It did not start: ${logs.join('\n')}`)));
    lines.on('line', (line) => {
      logs.push(line);
      if (line.includes('connector on port')) resolve();
    });
  });
  const port = (of: string) => logs.join('\n').match(new RegExp(`${of} on port (\\d+)`))[1];
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, 'exit');
  };
  return {
    url: `http://127.0.0.1:${port('page')}`,
    connector: `ws://127.0.0.1:${port('connector')}/call`,
    logs,
    child,
    stop,
  };
}

/** A socket that YapYeti opens to its connector, for a call. */
export class Leg {
  readonly messages: any[] = [];
  readonly audio: Buffer[] = [];
  closed = false;
  /** YapYeti ends the call and closes when it is asked to hang up. */
  obeys = true;

  constructor(readonly socket: WebSocket) {
    socket.on('error', () => undefined);
    socket.on('close', () => (this.closed = true));
    socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) return this.audio.push(data);
      this.messages.push(JSON.parse(data.toString()));
      if (this.obeys && this.asked.includes('hangup')) this.end({ by: 'local' });
    });
  }
  send(message: object) {
    this.socket.send(JSON.stringify({ v: 1, ...message }));
  }
  end(how: object) {
    this.send({ type: 'ended', ...how });
    this.socket.close(1000);
  }
  get asked() {
    return this.messages.map(({ type }) => type);
  }
}

export async function openLeg(
  phone: Phone,
  sessionId: string,
  direction: string,
  token = TOKEN,
  path = phone.connector,
  name = 'Ana',
) {
  const socket = new WebSocket(`${path}?instance=i1&callId=${sessionId}&direction=${direction}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const leg = new Leg(socket);
  await new Promise<void>((resolve, reject) => {
    socket.on('open', resolve);
    socket.on('unexpected-response', (request, response) => {
      request.destroy();
      reject(new Error(String(response.statusCode)));
    });
  });
  leg.send({ type: 'start', sessionId, direction, peer: { number: NUMBER, name } });
  return leg;
}

/** The routes of YapYeti that the phone uses. It opens the connector as the real one, and says it in the answer. */
export async function startYapYeti() {
  const state = {
    phone: undefined as Phone | undefined,
    requests: [] as { route: string; key: string; body: any }[],
    calls: [] as any[],
    legs: [] as Leg[],
    /** Answers instead of the usual one, by route. */
    answers: {} as Record<string, { status: number; body: any }>,
    /** Of the other person. */
    name: 'Ana',
    /** Time until YapYeti opens the socket. */
    beforeMs: 0,
    /** Time between the socket is open and the API answers. */
    delayMs: 0,
    sessions: 0,
  };
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const [, , route, instance] = req.url.split('/');
    const body = JSON.parse(text);
    state.requests.push({ route, key: String(req.headers.apikey), body });
    const answer = async () => {
      if (instance !== 'support') return { status: 404, body: {} };
      if (state.answers[route]) return state.answers[route];
      if (route === 'status')
        return { status: 200, body: { enabled: true, connected: true, bridgeConfigured: true, calls: state.calls } };
      if (route === 'history') return { status: 200, body: { calls: [] } };
      if (route !== 'place' && route !== 'accept') return { status: 200, body: {} };
      const sessionId = `session-${++state.sessions}`;
      await new Promise((resolve) => setTimeout(resolve, state.beforeMs));
      const direction = route === 'place' ? 'outgoing' : 'incoming';
      try {
        state.legs.push(await openLeg(state.phone, sessionId, direction, TOKEN, state.phone.connector, state.name));
      } catch {
        return { status: 503, body: {} };
      }
      await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      return { status: 201, body: { callId: body.callId ?? `PLACED${state.sessions}`, bridge: { sessionId } } };
    };
    const { status, body: said } = await answer();
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(said));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    asked: (route: string) => state.requests.filter((request) => request.route === route),
    ring: (callId: string, peer = `${NUMBER}@s.whatsapp.net`) =>
      state.calls.push({ callId, direction: 'incoming', peer, status: 'ringing', createdAt: new Date().toISOString() }),
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  });
}

export const post = (phone: Phone, path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(`${phone.url}${path}`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

export async function signIn(phone: Phone, user = 'ana', headers = {}) {
  const response = await post(phone, '/login', { user, password: PASSWORD }, headers);
  if (response.status !== 200) throw new Error(`login: ${response.status}`);
  return response.headers.get('set-cookie').split(';')[0];
}

/** An open page. */
export class Page {
  readonly messages: any[] = [];
  readonly audio: Buffer[] = [];
  closed?: number;
  readonly socket: WebSocket;
  readonly opened: Promise<void>;

  constructor(phone: Phone, cookie: string, origin = ORIGIN) {
    this.socket = new WebSocket(`${phone.url.replace('http', 'ws')}/line`, {
      headers: { cookie, ...(origin && { origin }) },
    });
    this.socket.on('error', () => undefined);
    this.socket.on('close', (code) => (this.closed = code));
    this.socket.on('message', (data: Buffer, isBinary) =>
      isBinary ? this.audio.push(data) : this.messages.push(JSON.parse(data.toString())),
    );
    this.opened = new Promise((resolve, reject) => {
      this.socket.on('open', resolve);
      this.socket.on('unexpected-response', (request, response) => {
        request.destroy();
        reject(new Error(String(response.statusCode)));
      });
    });
    this.opened.catch(() => undefined);
  }
  ask(message: object) {
    this.socket.send(JSON.stringify(message));
  }
  last(type: string) {
    return this.messages.filter((message) => message.type === type).at(-1);
  }
}
