import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { inspect } from 'node:util';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { NatsController } from '@api/integrations/event/nats/nats.controller';
import { configService } from '@config/env.config';

/** As much of a NATS server as a client that publishes needs. */
function natsServer(maxPayload = 100 * 1024 * 1024) {
  const sockets = new Set<Socket>();
  const texts: string[] = [];
  let received = 0;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined).on('close', () => sockets.delete(socket));
    socket.write(`INFO {"server_id":"x","version":"2.10.0","proto":1,"max_payload":${maxPayload},"headers":true}\r\n`);
    let isReady = false;
    socket.on('data', (data) => {
      received += data.length;
      const text = data.toString('latin1');
      if (!isReady && text.includes('PING\r\n')) {
        isReady = true;
        socket.write('PONG\r\n');
      }
      for (const [, n] of text.matchAll(/"n":(\d+)/g)) texts.push(n);
    });
  });
  return {
    texts,
    get received() {
      return received;
    },
    async start(port = 0) {
      server.listen(port, '127.0.0.1');
      await once(server, 'listening');
      return (server.address() as any).port as number;
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    },
  };
}

let logged: string;
let port: number;
let server: ReturnType<typeof natsServer>;
let nats: NatsController;

beforeEach(async () => {
  logged = '';
  vi.spyOn(console, 'log').mockImplementation(
    (...args) => void (logged += `${args.map((arg) => inspect(arg)).join(' ')}\n`),
  );
  server = natsServer();
  port = await server.start();
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
    key === 'NATS' ? { ENABLED: true, URI: `nats://127.0.0.1:${port}`, EVENTS: {} } : get(key)) as any);
  const findUnique = async () => ({ enabled: true, events: ['MESSAGES_UPSERT'] });
  nats = new NatsController(
    { nats: { findUnique } } as any,
    { waInstances: { one: { instanceId: 'i' }, two: { instanceId: 'j' } } } as any,
  );
});
afterEach(async () => {
  void nats.natsClient?.close();
  await server.stop();
  vi.restoreAllMocks();
});

const emit = (n: number, extra: object = {}, instanceName = 'one') =>
  nats.emit({
    instanceName,
    origin: 'test',
    event: 'messages.upsert',
    data: { ...extra, n },
    local: true,
  } as any);

it('NATS that does not answer at the start does not stop it, and gets the events once it does', async () => {
  await server.stop();
  const init = nats.init();
  await emit(1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await server.start(port);
  await init;
  await emit(2);
  await vi.waitFor(() => expect(server.texts).toEqual(['2']));
});

it('NATS gets the events again after it was away, with a limit for the ones that wait', async () => {
  await nats.init();
  const { options } = (nats.natsClient as any).protocol;
  expect(options).toMatchObject({ maxReconnectAttempts: -1, waitOnFirstConnect: true, ignoreAuthErrorAbort: true });
  await emit(1);
  await vi.waitFor(() => expect(server.texts).toEqual(['1']));

  await server.stop();
  await vi.waitFor(() => expect(logged).toContain('NATS disconnected'));
  const text = 'A'.repeat(1024 * 1024);
  for (let n = 100; n < 140; n++) await emit(n, { text });
  expect((nats.natsClient as any).protocol.outbound.size()).toBeLessThan(17 * 1024 * 1024);

  const before = server.received;
  await server.start(port);
  await vi.waitFor(() => expect(logged).toContain('NATS connected again. Events lost meanwhile: 25'), 8000);
  await emit(3);
  await vi.waitFor(() => expect(server.texts).toContain('3'), 3000);
  // The first ones that waited arrive too.
  expect(server.texts).toEqual(expect.arrayContaining(['100', '114']));
  expect(server.texts).not.toContain('115');
  expect(server.received - before).toBeLessThan(17 * 1024 * 1024);
});

it('an event larger than NATS takes does not stop the ones that waited with it, nor the next time', async () => {
  await server.stop();
  server = natsServer(1024 * 1024);
  await server.start(port);
  await nats.init();
  for (const first of [1, 11]) {
    logged = '';
    await server.stop();
    await vi.waitFor(() => expect(logged).toContain('NATS disconnected'));
    await emit(first);
    await emit(first + 1, { text: 'A'.repeat(2 * 1024 * 1024) });
    await emit(first + 2);
    await server.start(port);
    await vi.waitFor(() => expect(logged).toContain('NATS connected again. Events lost meanwhile: 1'), 8000);
    await vi.waitFor(() => expect(server.texts).toContain(`${first + 2}`), 3000);
  }
  expect(server.texts).toEqual(['1', '3', '11', '13']);
});

it('an instance with many events does not take the place of the others while NATS is away', async () => {
  await nats.init();
  await server.stop();
  await vi.waitFor(() => expect(logged).toContain('NATS disconnected'));
  for (let n = 100; n < 120; n++) await emit(n, { text: 'A'.repeat(1024 * 1024) });
  for (let n = 200; n < 203; n++) await emit(n, { text: 'A'.repeat(1024 * 1024) }, 'two');
  await server.start(port);
  await vi.waitFor(() => expect(server.texts).toContain('202'), 8000);
  expect(server.texts).toEqual([...Array(12).keys()].map((n) => `${100 + n}`).concat(['200', '201', '202']));
});
