import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';

import { configService } from '@config/env.config';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  waMonitor: { waInstances: {} as Record<string, unknown> },
  prismaRepository: { instance: { findMany: vi.fn() } },
  instanceController: {} as any,
}));
vi.mock('@api/server.module', () => server);

// The route index goes first, as in src/main.ts: the cycle abstract.router -> @exceptions -> routes/index.router needs it.
import '@api/routes/index.router';
import { InstanceController } from '@api/controllers/instance.controller';
import { instanceExistsGuard, instanceLoggedGuard } from '@api/guards/instance.guard';
import { InstanceRouter } from '@api/routes/instance.router';

let http: ReturnType<typeof createServer>;
beforeEach(async () => {
  // The sessions are in Redis, under the id of each instance, and never under its name.
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
    key === 'CACHE'
      ? { REDIS: { ENABLED: true, SAVE_INSTANCES: true } }
      : key === 'DATABASE'
        ? { ...get<any>(key), CONNECTION: { CLIENT_NAME: 'mine' } }
        : get(key)) as any);
  const rows = [
    { name: 'waiting', clientName: 'mine' },
    { name: 'theirs', clientName: 'another server' },
  ];
  server.prismaRepository.instance.findMany.mockImplementation(async ({ where }: any) =>
    rows.filter((row) => row.name === where.name && (!where.clientName || row.clientName === where.clientName)),
  );
  server.instanceController = Object.assign(Object.create(InstanceController.prototype), {
    waMonitor: server.waMonitor,
    logger: { error: vi.fn(), warn: vi.fn() },
  });
  const app = express();
  app.use(express.json());
  const guards = [instanceExistsGuard, instanceLoggedGuard];
  app.use('/instance', new InstanceRouter(configService, ...(guards as any[])).router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status ?? 500).json(error));
  http = createServer(app).listen(0, '127.0.0.1');
  await new Promise((resolve) => http.once('listening', resolve));
});
afterEach(() => {
  http.close();
  vi.restoreAllMocks();
});

const logout = async (name: string) => {
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/instance/logout/${name}`;
  const response = await fetch(url, { method: 'DELETE' });
  return { status: response.status, body: JSON.stringify(await response.json()) };
};

it('with the sessions only in Redis, one that waits for its turn exists: the logout says to repeat it', async () => {
  expect(await logout('waiting')).toEqual({ status: 500, body: expect.stringContaining('repeat the logout') });
});

it('one that is nowhere still does not exist', async () => {
  expect(await logout('nobody')).toEqual({ status: 404, body: expect.stringContaining('does not exist') });
});

it('one of another server that shares the database cannot be touched from here, and its name is taken', async () => {
  expect(await logout('theirs')).toEqual({ status: 404, body: expect.stringContaining('does not exist') });
  const create = { baseUrl: '/instance', path: '/create', body: { instanceName: 'theirs' } } as any;
  await expect(instanceLoggedGuard(create, {} as any, vi.fn())).rejects.toMatchObject({ status: 403 });
});
