import { AddressInfo, createServer, Server, Socket } from 'net';
import { once } from 'events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createPrismaAdapter, withKeepAlive } from '@api/repository/repository.service';

// The real drivers, against a server that takes the connection and never says anything.
let server: Server;
let received: Buffer;
let sockets: Socket[];
let keepAlive: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  [received, sockets] = [Buffer.alloc(0), []];
  server = createServer((socket) => {
    sockets.push(socket);
    socket.on('data', (data) => (received = Buffer.concat([received, data]))).on('error', () => undefined);
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  keepAlive = vi.spyOn(Socket.prototype, 'setKeepAlive');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  sockets.forEach((socket) => socket.destroy());
  server.close();
});
const uri = (rest: string) => `//user:p%40ss@127.0.0.1:${(server.address() as AddressInfo).port}/evolution${rest}`;

it('asks PostgreSQL if it is still there, with the schema and the options of the address', async () => {
  vi.stubEnv('DATABASE_PROVIDER', 'postgresql');
  const address = `postgresql:${uri('?schema=tenant_a&application_name=yapyeti')}`;
  const adapter: any = await createPrismaAdapter(address).connect();
  expect(adapter.getConnectionInfo()).toMatchObject({ schemaName: 'tenant_a' });
  const asked = adapter.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] }).catch((error: Error) => error);
  await vi.waitFor(() => expect(received.toString()).toContain('yapyeti'));
  expect(received.toString()).toContain('evolution');
  expect(keepAlive.mock.calls).toEqual([[true, 10_000]]);
  // As the system does with a connection whose other side does not answer.
  sockets[0].destroy();
  expect(await asked).toBeInstanceOf(Error);
  await adapter.dispose();
});

it.each([
  ['mysql://user:p%40s%2Fs%3F@db:3306/evolution', '?keepAliveDelay=10000'],
  ['mysql://user:p%40ss@db:3306/evolution?', 'keepAliveDelay=10000'],
  ['mysql://user:p%40ss@db:3306/evolution?initSql=SET%20NAMES%20utf8mb4&prepareCacheLength=0', '&keepAliveDelay=10000'],
  ['mysql://user:p%40ss@db:3306/evolution?keepAliveDelay=3000', ''],
  ['mysql://user:p%40ss@db:3306/evolution?enableKeepAlive=true&initSql=SET%20NAMES', ''],
  ['not an address', ''],
])('only adds the option to the address of MySQL: %s', (address, added) => {
  expect(withKeepAlive(address)).toBe(address + added);
});

it.each([
  ['', 10_000],
  ['&keepAliveDelay=3000', 3_000],
])('asks MySQL if it is still there, with the options of the address (%s)', async (option, delay) => {
  vi.stubEnv('DATABASE_PROVIDER', 'mysql');
  // The pool tries for as long as its own option says.
  const address = `mysql:${uri(`?acquireTimeout=300&connectionLimit=1${option}`)}`;
  const start = Date.now();
  const connected = Promise.resolve(createPrismaAdapter(address).connect()).then(
    (adapter) => adapter.dispose(),
    () => undefined,
  );
  await vi.waitFor(() => expect(keepAlive.mock.calls[0]).toEqual([true, delay]));
  await connected;
  expect(Date.now() - start).toBeLessThan(5_000);
});
