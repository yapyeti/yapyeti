import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { call, createInstance, deleteInstance, type TestInstance, uniqueSuffix } from './client';
import { API_URL, GLOBAL_API_KEY } from './env';

const suffix = uniqueSuffix();
const EVENT = 'typebot.change-status';
const sockets: Socket[] = [];
let a: TestInstance;
let b: TestInstance;

async function listen(apikey?: string) {
  const socket = io(API_URL, { reconnection: false, forceNew: true, transports: ['websocket'], auth: { apikey } });
  sockets.push(socket);
  const instances: string[] = [];
  socket.on(EVENT, ({ instance }) => instances.push(instance));
  const connected = await new Promise<boolean>((resolve) => {
    socket.on('connect', () => resolve(true));
    socket.on('connect_error', () => resolve(false));
  });
  return { connected, instances };
}

const trigger = ({ name, token }: TestInstance) =>
  call(`/typebot/changeStatus/${name}`, { key: token, body: { remoteJid: 'contact', status: 'paused' } });

beforeAll(async () => {
  a = await createInstance(`ws-a-${suffix}`);
  b = await createInstance(`ws-b-${suffix}`);
});

afterAll(async () => {
  for (const socket of sockets) socket.disconnect();
  await deleteInstance(a.name);
  await deleteInstance(b.name);
});

it('needs a key and delivers to each token only its own instance', async () => {
  expect((await listen()).connected).toBe(false);

  const own = await listen(a.token);
  const all = await listen(GLOBAL_API_KEY);
  await trigger(a);
  await trigger(b);
  await vi.waitFor(() => expect([own.instances.length, all.instances.length]).toEqual([1, 2]), { timeout: 10_000 });
  // And nothing else comes behind.
  await new Promise((resolve) => setTimeout(resolve, 500));

  expect(own.instances).toEqual([a.name]);
  expect([...all.instances].sort()).toEqual([a.name, b.name]);
});

it('saves which events an instance wants, and refuses the ones that do not exist', async () => {
  const set = (body: unknown) => call(`/websocket/set/${a.name}`, { key: a.token, body });

  const saved = await set({ websocket: { enabled: true, events: ['QRCODE_UPDATED'] } });
  expect(saved.status).toBe(201);
  const found = await call(`/websocket/find/${a.name}`, { key: a.token });
  expect(found.json).toMatchObject({ enabled: true, events: ['QRCODE_UPDATED'] });

  expect((await set({ websocket: { enabled: true, events: ['NO_SUCH_EVENT'] } })).status).toBe(400);
  expect((await set({ websocket: { events: [] } })).status).toBe(400);
  expect((await set({})).status).toBe(400);
});
