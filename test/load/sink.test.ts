import type { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createSink } from './support/sink.mjs';

const sink = createSink();
let url: string;
const post = (path: string, body: unknown = {}) => fetch(`${url}/${path}`, { method: 'POST', body: JSON.stringify(body) });
const stats = async () => (await fetch(`${url}/stats`)).json() as any;
const event = (instance: string) => ({ instance, data: { message: { conversation: `t=${Date.now() - 100} hello` } } });

beforeAll(async () => {
  await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;
});
beforeEach(() => post('reset'));
afterAll(() => void sink.close());

it('measures the delay of each delivery', async () => {
  await post('ok/a', event('a'));
  const { ok, misplaced } = await stats();
  expect(ok.count).toBe(1);
  expect(ok.p95).toBeGreaterThanOrEqual(100);
  expect(misplaced).toBe(0);
});

it('sees an event that reached the address of another instance', async () => {
  await post('ok/a', event('b'));
  expect((await stats()).misplaced).toBe(1);
});

it('holds the dead ones until they are released', async () => {
  let isAnswered = false;
  const dead = post('dead/a', event('a')).then(() => (isAnswered = true));
  await expect.poll(async () => (await stats()).pending).toBe(1);
  expect(isAnswered).toBe(false);
  await post('release');
  await dead;
  expect((await stats()).pending).toBe(0);
});
