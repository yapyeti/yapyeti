import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { server } = vi.hoisted(() => ({ server: {} as any }));
vi.mock('@api/server.module', () => server);

// First: the routers and the abstract one import each other.
import '@api/routes/index.router';

import { GroupController } from '@api/controllers/group.controller';
import { GroupRouter } from '@api/routes/group.router';

const inviteCode = 'AbCdEfGhIjKlMnOpQrStUv';
const joined = { accepted: true, groupJid: '120363000000000002@g.us' };
let accept: ReturnType<typeof vi.fn>;
let other: ReturnType<typeof vi.fn>;
let listening: ReturnType<express.Express['listen']>;

beforeEach(async () => {
  accept = vi.fn(async () => joined);
  other = vi.fn();
  server.groupController = new GroupController({
    waInstances: { one: { acceptInviteCode: accept }, other: { acceptInviteCode: other } },
  } as any);
  const app = express().use(express.json()).use('/group', new GroupRouter().router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status || 500).json(error));
  await new Promise<void>((resolve) => (listening = app.listen(0, '127.0.0.1', () => resolve())));
});

afterEach(() => void listening.close());

const ask = async (query: string, body?: object) => {
  const url = `http://127.0.0.1:${(listening.address() as AddressInfo).port}/group/acceptInviteCode/one${query}`;
  const headers = { 'content-type': 'application/json' };
  const res = await fetch(url, body && { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

it('joins with a POST, only in the instance of the address', async () => {
  expect(await ask('', { inviteCode, instanceName: 'other' })).toEqual({ status: 201, body: joined });
  expect(accept).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ inviteCode }));
  expect(other).not.toHaveBeenCalled();
});

it('still joins with the GET', async () => {
  expect(await ask(`?inviteCode=${inviteCode}`)).toEqual({ status: 200, body: joined });
  expect(accept).toHaveBeenCalledExactlyOnceWith({ inviteCode });
});

it.each([{}, { inviteCode: '' }, { inviteCode: 'short' }])('refuses %j without asking WhatsApp', async (body) => {
  const answer = await ask('', body);
  expect(answer.status).toBe(400);
  expect(JSON.stringify(answer.body.message)).toContain('inviteCode');
  expect(accept).not.toHaveBeenCalled();
});
