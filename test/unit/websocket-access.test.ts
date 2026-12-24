import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';

import { io, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { WebsocketController } from '@api/integrations/event/websocket/websocket.controller';
import { configService } from '@config/env.config';

const GLOBAL_KEY = 'websocket-global-key';
const rows = [
  { id: 'id-a', name: 'a', token: 'token-a' },
  { id: 'id-b', name: 'b', token: 'token-b' },
  { id: 'id-quiet', name: 'quiet', token: 'token-quiet' },
  // Only in the database: the server is starting.
  { id: 'id-later', name: 'later', token: 'token-later' },
];

let httpServer: Server;
let controller: WebsocketController;
let url: string;
let waInstances: Record<string, any>;
let clients: Socket[] = [];
const sendNode = vi.fn();

beforeEach(async () => {
  const get = configService.get.bind(configService);
  const overrides: Record<string, unknown> = {
    WEBSOCKET: { ENABLED: true, GLOBAL_EVENTS: true, ALLOWED_HOSTS: '*' },
    AUTHENTICATION: { API_KEY: { KEY: GLOBAL_KEY } },
    LOG: { LEVEL: [] },
  };
  vi.spyOn(configService, 'get').mockImplementation((key: any) => overrides[key] ?? get(key));

  const instance = (id: string) => ({ instanceId: id, baileysSendNode: sendNode });
  waInstances = Object.fromEntries(
    ['a', 'b', 'quiet', 'id-a', 'id-b'].map((name) => [name, instance(name.startsWith('id-') ? name : `id-${name}`)]),
  );
  controller = new WebsocketController(
    {
      instance: {
        findFirst: async ({ where }: any) => rows.find((row) => row.token === where.token) ?? null,
        findMany: async ({ where }: any) => rows.filter((row) => row.token === where.token),
        // As MySQL compares.
        findUnique: async ({ where }: any) => rows.find(({ name }) => name === where.name.toLowerCase()) ?? null,
      },
      websocket: { findUnique: async () => ({ enabled: true, events: ['MESSAGES_UPSERT'] }) },
    } as any,
    { waInstances } as any,
  );

  httpServer = createServer();
  controller.init(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  // Namespaces exist from the first event of each instance.
  await emit('a', 'first');
  await emit('b', 'first');
});

afterEach(async () => {
  for (const client of clients) client.disconnect();
  clients = [];
  await controller.socket.close();
  vi.restoreAllMocks();
  sendNode.mockReset();
});

const emit = (instanceName: string, data: string) =>
  controller.emit({ instanceName, origin: 'test', event: 'messages.upsert', data } as any);

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

/** What `check` expects arrives, however long the sockets take, and nothing else comes behind it. */
async function settled(check: () => void) {
  await vi.waitFor(check, 5_000);
  await settle();
  check();
}

async function connect(namespace: string, options: Record<string, unknown> = {}) {
  const socket = io(`${url}${namespace}`, {
    reconnection: false,
    forceNew: true,
    transports: ['websocket'],
    ...options,
  });
  clients.push(socket);
  const received: string[] = [];
  socket.on('messages.upsert', ({ data }) => received.push(data));

  const error = await new Promise<string | null>((resolve) => {
    socket.on('connect', () => resolve(null));
    socket.on('connect_error', ({ message }) => resolve(message));
  });
  return { socket, received, error };
}

const withKey = (apikey: string) => ({ query: { apikey } });

describe('WebSocket access', () => {
  it.each(['/', '/a'])('rejects a local connection without a key on %s', async (namespace) => {
    expect((await connect(namespace)).error).not.toBeNull();
  });

  it('rejects an unknown key', async () => {
    expect((await connect('/', withKey('unknown'))).error).not.toBeNull();
    expect((await connect('/', { auth: { apikey: 'unknown' } })).error).not.toBeNull();
  });

  it('rejects the namespace of another instance', async () => {
    expect((await connect('/b', withKey('token-a'))).error).not.toBeNull();
  });

  it.each(['quiet', 'later'])('lets in the clients of %s before its first event, only with its key', async (name) => {
    expect((await connect(`/${name}`)).error).toBe('Invalid apiKey');
    expect((await connect(`/${name}`, { auth: { apikey: 'token-a' } })).error).toBe('Invalid apiKey');
    expect((await connect(`/${name}`, withKey('token-a'))).error).toBe('Invalid apiKey');

    const own = await connect(`/${name}`, withKey(`token-${name}`));
    expect(own.error).toBeNull();

    waInstances[name] ??= { instanceId: `id-${name}` };
    await emit(name, 'the first');
    await settled(() => expect(own.received).toEqual(['the first']));
  });

  it('has no address for an instance that does not exist', async () => {
    for (const name of ['nobody', 'LATER', 'Later'])
      expect((await connect(`/${name}`, withKey(GLOBAL_KEY))).error).toBe('Invalid namespace');
  });

  it.each([
    ['no key', {}],
    ['the key of another instance', withKey('token-a')],
    ['a wrong key', { auth: { apikey: 'unknown' } }],
  ])('refuses every client alike with %s', async (_case, options) => {
    const names = ['b', 'quiet', 'later', 'LATER', 'nobody'];
    const answers = await Promise.all(names.map(async (name) => (await connect(`/${name}`, options)).error));
    expect(answers).toEqual(names.map(() => 'Invalid apiKey'));
  });

  it('keeps no address of the ones that were refused, only those of the instances', async () => {
    const names = Array.from({ length: 20 }, (_, index) => `/nobody-${index}`);
    for (const options of [{}, withKey(GLOBAL_KEY)]) await Promise.all(names.map((name) => connect(name, options)));
    await connect('/quiet');
    await settled(() => expect([...controller.socket._nsps.keys()].sort()).toEqual(['/', '/a', '/b', '/quiet']));
  });

  it('a refused client does not cut the others of the same instance', async () => {
    const own = await connect('/quiet', withKey('token-quiet'));
    await connect('/quiet');
    own.socket.disconnect();
    const [again] = await Promise.all([connect('/quiet', withKey('token-quiet')), connect('/quiet')]);
    expect(again.error).toBeNull();
    await emit('quiet', 'still here');
    await settled(() => expect(again.received).toEqual(['still here']));
  });

  it('gives each token only the events of its instance', async () => {
    const shared = await connect('/', withKey('token-a'));
    const own = await connect('/a', withKey('token-a'));
    expect([shared.error, own.error]).toEqual([null, null]);

    await emit('a', 'for a');
    await emit('b', 'for b');
    await settled(() => {
      expect(shared.received).toEqual(['for a']);
      expect(own.received).toEqual(['for a']);
    });
  });

  it.each([
    ['the query', withKey(GLOBAL_KEY)],
    ['a header', { extraHeaders: { apikey: GLOBAL_KEY } }],
    ['the auth payload', { auth: { apikey: GLOBAL_KEY } }],
  ])('gives the global key sent in %s every event', async (_case, options) => {
    const shared = await connect('/', options);
    const other = await connect('/b', options);
    expect([shared.error, other.error]).toEqual([null, null]);

    await emit('a', 'for a');
    await emit('b', 'for b');
    await settled(() => {
      expect(shared.received).toEqual(['for a', 'for b']);
      expect(other.received).toEqual(['for b']);
    });
  });

  it('does not run WhatsApp nodes sent by a client', async () => {
    const { socket } = await connect('/', withKey(GLOBAL_KEY));
    socket.emit('sendNode', { instanceId: 'id-b', stanza: {} });
    await settle();
    expect(sendNode).not.toHaveBeenCalled();
  });
});
