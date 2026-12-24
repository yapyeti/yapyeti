import { mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { call, createInstance, deleteInstance, type TestInstance, uniqueSuffix } from './client';
import { GLOBAL_API_KEY } from './env';

const suffix = uniqueSuffix();
let a: TestInstance;
let b: TestInstance;

beforeAll(async () => {
  a = await createInstance(`access-a-${suffix}`);
  b = await createInstance(`access-b-${suffix}`);
});

afterAll(async () => {
  await deleteInstance(a.name);
  await deleteInstance(b.name);
});

describe('routes reserved for the global key', () => {
  const query = '?x=/instance/fetchInstances';

  it.each(['', query, '?x=/instance/create'])('rejects an instance token on /instance/create%s', async (suffixQuery) => {
    const instanceName = `access-new-${suffix}`;
    const res = await call(`/instance/create${suffixQuery}`, { key: a.token, body: { instanceName } });
    if (res.status === 201) await deleteInstance(instanceName);

    expect(res.status).toBe(401);
  });

  it.each(['', query])('rejects an instance token on /verify-creds%s', async (suffixQuery) => {
    expect((await call(`/verify-creds${suffixQuery}`, { method: 'POST', key: a.token })).status).toBe(401);
  });

  it.each(['', query])('rejects an instance token on /evohub/channels/:id%s', async (suffixQuery) => {
    expect((await call(`/evohub/channels/not-an-id${suffixQuery}`, { key: a.token })).status).toBe(401);
  });

  it('rejects an instance token on /baileys/sendNode, which skips the send limits', async () => {
    const path = `/baileys/sendNode/${a.name}`;
    expect((await call(path, { key: a.token, body: {} })).status).toBe(401);
    expect((await call(path, { key: GLOBAL_API_KEY, body: {} })).status).not.toBe(401);
  });

  it('keeps accepting the global key', async () => {
    expect((await call('/verify-creds', { method: 'POST', key: GLOBAL_API_KEY })).status).toBe(200);
  });
});

describe('routes of one instance', () => {
  it.each(['', '?x=/instance/fetchInstances', '?x=/instance/create'])(
    'rejects the token of another instance%s',
    async (suffixQuery) => {
      expect((await call(`/instance/connectionState/${b.name}${suffixQuery}`, { key: a.token })).status).toBe(401);
    },
  );

  it('answers the same without a valid key whether the instance exists or not', async () => {
    for (const key of [undefined, 'wrong-key', a.token]) {
      const [existing, missing] = await Promise.all(
        [b.name, `missing-${suffix}`].map((name) => call(`/instance/connectionState/${name}`, { key })),
      );
      expect(existing.status).toBe(401);
      expect(missing).toEqual(existing);
    }
  });

  it('answers 404 for a missing instance whatever the query says', async () => {
    const path = `/instance/connectionState/missing-${suffix}`;
    expect((await call(path, { key: GLOBAL_API_KEY })).status).toBe(404);
    expect((await call(`${path}?x=/instance/fetchInstances`, { key: GLOBAL_API_KEY })).status).toBe(404);
  });

  it('accepts its own token and the global key', async () => {
    expect((await call(`/instance/connectionState/${a.name}`, { key: a.token })).status).toBe(200);
    expect((await call(`/instance/connectionState/${a.name}`, { key: GLOBAL_API_KEY })).status).toBe(200);
  });

  it('lists only its own instance on /instance/fetchInstances', async () => {
    for (const path of ['/instance/fetchInstances', '/instance/fetchInstances/']) {
      const res = await call(path, { key: a.token });
      expect(res.status).toBe(200);
      expect(res.json.map((instance: { name: string }) => instance.name)).toEqual([a.name]);
    }
    expect((await call(`/instance/fetchInstances?instanceName=${b.name}`, { key: a.token })).status).toBe(401);
  });
});

it('limits how many recipients a status can list', async () => {
  const body = { type: 'text', content: 'x', statusJidList: Array.from({ length: 1001 }, (_, i) => `${i}`) };
  const res = await call(`/message/sendStatus/${a.name}`, { key: a.token, body });
  expect(res.status).toBe(400);
  expect(res.text).toContain('1000');
});

it('never serves the store folder, where session files may live', async () => {
  const folder = join(process.cwd(), 'store');
  const file = `probe-${suffix}.json`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, file), '{}');

  try {
    expect((await call(`/store/${file}`)).status).toBe(404);
  } finally {
    rmSync(join(folder, file));
    // Only goes away when nothing else is in it.
    try {
      rmdirSync(folder);
    } catch {
      // It was there before.
    }
  }
});
