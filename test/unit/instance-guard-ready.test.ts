import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';

import { configService } from '@config/env.config';
import express from 'express';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  waMonitor: { waInstances: {} as Record<string, any>, isLoading: true },
  prismaRepository: { instance: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() } },
}));
vi.mock('@api/server.module', () => server);

// The route index goes first, as in src/main.ts: the cycle abstract.router -> @exceptions -> routes/index.router needs it.
import '@api/routes/index.router';
import { authGuard } from '@api/guards/auth.guard';
import { instanceExistsGuard } from '@api/guards/instance.guard';

// The real guards, in the order of src/api/routes/index.router.ts, in front of routes that only say that they were reached.
const rows = [
  { id: 'id-1', name: 'shop', token: 'key-of-shop' },
  { id: 'id-2', name: 'bakery', token: 'key-of-bakery' },
];
const http = createServer();
beforeAll(async () => {
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
    key === 'AUTHENTICATION' ? { ...get<any>(key), API_KEY: { KEY: 'global-key' } } : get(key)) as any);
  const find = async ({ where }: any) =>
    rows.filter((row) => Object.entries(where).every(([name, value]) => !(name in row) || (row as any)[name] === value));
  const { instance } = server.prismaRepository;
  instance.findMany.mockImplementation(find);
  for (const one of [instance.findFirst, instance.findUnique]) one.mockImplementation(async (query) => (await find(query))[0]);

  const app = express();
  app.all('/:area/:action/:instanceName', authGuard.apikey as any, instanceExistsGuard as any, (_req, res) => void res.json('reached'));
  app.use((error: any, _req: any, res: any, _next: any) => {
    if (error.retryAfter) res.set('retry-after', String(error.retryAfter));
    res.status(error.status ?? 500).json(error.message);
  });
  http.on('request', app).listen(0, '127.0.0.1');
  await new Promise((resolve) => http.once('listening', resolve));
});
afterAll(() => void http.close());
beforeEach(() => {
  server.waMonitor.waInstances = {};
  server.waMonitor.isLoading = true;
});

const ask = async (route: string, apikey = 'key-of-shop', name = 'shop') => {
  const [method, path] = route.split(' ');
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}${path}/${name}`;
  const answer = await fetch(url, { method, headers: { apikey } });
  return { status: answer.status, retryAfter: answer.headers.get('retry-after'), message: await answer.json() };
};
const notReady = (reason: string) => ({
  status: 503,
  retryAfter: '5',
  message: [`The "shop" instance is not ${reason} yet, and nothing was done. Repeat it in a moment`, { nothingSent: true }],
});

it.each([
  'POST /message/sendText',
  'POST /voip/history',
  'POST /chat/findMessages',
  'POST /webhook/set',
  'GET /proxy/find',
  'GET /webhook/find',
  'GET /settings/find',
  'GET /chatwoot/find',
  'POST /instance/setPresence',
  'POST /Message/sendText',
  'POST /typebot/start',
  'POST /typebot/changeStatus',
])('%s says to repeat it while the instance is not loaded', async (route) => {
  expect(await ask(route)).toEqual(notReady('loaded'));
});

it.each([
  'POST /typebot/create',
  'PUT /dify/update',
  'POST /openai/creds',
  'GET /typebot/find',
  'DELETE /instance/logout',
  'GET /settings/sendLimits',
  'POST /settings/sendLimits',
  'POST /settings/resumeSending',
])('%s does not need it loaded, and goes on', async (route) => {
  expect(await ask(route)).toMatchObject({ status: 200, message: 'reached' });
});

it('a send says to repeat it while the instance has not connected since the start, and a reading goes on', async () => {
  server.waMonitor.waInstances.shop = { isStarting: true };
  for (const path of ['/message/sendText', '/Message/sendText', '/call/offer', '/voip/place', '/group/sendInvite', '/typebot/start', '/newsletter/publish', '/chat/updateMessage', '/chat/deleteMessageForEveryone'])
    expect(await ask(`POST ${path}`), path).toEqual(notReady('connected'));
  expect(await ask('POST /chat/findMessages')).toMatchObject({ status: 200 });

  server.waMonitor.waInstances.shop = { isStarting: false };
  expect(await ask('POST /message/sendText')).toMatchObject({ status: 200 });
});

it('one that was not loaded when the rest were is not said to be on its way', async () => {
  server.waMonitor.isLoading = false;
  expect(await ask('POST /message/sendText')).toMatchObject({ status: 200 });
});

it('without permission the answer is the same, whether the instance exists, is starting, or not', async () => {
  for (const key of ['wrong', 'key-of-bakery']) {
    const answers = [await ask('POST /message/sendText', key), await ask('POST /message/sendText', key, 'nobody')];
    server.waMonitor.waInstances.shop = { isStarting: true };
    answers.push(await ask('POST /message/sendText', key));
    for (const answer of answers) expect(answer).toEqual({ ...answers[0], status: 401, retryAfter: null });
    server.waMonitor.waInstances = {};
  }
  expect(await ask('POST /message/sendText', 'global-key', 'nobody')).toMatchObject({ status: 404 });
});
