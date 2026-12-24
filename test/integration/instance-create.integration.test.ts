import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { call, createInstance, deleteInstance, type TestInstance, uniqueSuffix } from './client';
import { GLOBAL_API_KEY } from './env';

const suffix = uniqueSuffix();
let existing: TestInstance;

const create = (body: Record<string, unknown>) => call('/instance/create', { key: GLOBAL_API_KEY, body });

// The removal listener runs in the background, so the check waits for it before trusting the listing.
async function expectUntouched(instance: TestInstance) {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const listed = await call(`/instance/fetchInstances?instanceName=${instance.name}`, { key: GLOBAL_API_KEY });
  expect(listed.status).toBe(200);
  expect(listed.json[0]).toMatchObject({ id: instance.id, token: instance.token });
}

beforeAll(async () => {
  existing = await createInstance(`create-a-${suffix}`);
});

afterAll(async () => {
  await deleteInstance(existing.name);
});

describe('instance creation with a name already in use', () => {
  it.each([
    ['the same name', (name: string) => name],
    ['a leading space', (name: string) => ` ${name}`],
    ['trailing whitespace', (name: string) => `${name}\t `],
  ])('rejects %s and keeps the existing instance', async (_case, variant) => {
    const res = await create({ instanceName: variant(existing.name) });

    expect(res.status).toBe(403);
    await expectUntouched(existing);
  });

  it('keeps one instance when two creations race for the same name', async () => {
    const instanceName = `create-race-${suffix}`;
    const results = await Promise.all([create({ instanceName }), create({ instanceName })]);
    const winners = results.filter(({ status }) => status === 201);
    const [rejected] = results.filter(({ status }) => status !== 201);

    try {
      expect(winners).toHaveLength(1);
      // 403 when the name was already taken on arrival, 400 when both got as far as saving it.
      expect([400, 403]).toContain(rejected.status);
      const { json } = winners[0];
      await expectUntouched({ name: instanceName, id: json.instance.instanceId, token: json.hash });
    } finally {
      await deleteInstance(instanceName);
    }
  });
});

describe('instance creation that fails', () => {
  it('removes what the same request had created', async () => {
    const instanceName = `create-fail-${suffix}`;
    // The number is checked after the instance is saved.
    const failed = await create({ instanceName, integration: 'WHATSAPP-BUSINESS', token: `token-${suffix}` });
    expect(failed.status).toBe(400);

    // The removal goes on after the answer.
    const status = async () =>
      (await call(`/instance/fetchInstances?instanceName=${instanceName}`, { key: GLOBAL_API_KEY })).status;
    await expect.poll(status, { timeout: 10000 }).toBe(404);
  });

  it.each([[{}], [['x']], [5], [''], ['   ']])('rejects the name %j', async (instanceName) => {
    expect((await create({ instanceName })).status).toBe(400);
  });
});

describe('instance creation in normal use', () => {
  it('trims the name and creates the instance', async () => {
    const instanceName = `create-trim-${suffix}`;
    const res = await create({ instanceName: ` ${instanceName} ` });
    try {
      expect(res.status).toBe(201);
      expect(res.json.instance.instanceName).toBe(instanceName);
    } finally {
      await deleteInstance(instanceName);
    }
  });
});

describe('the token of an instance', () => {
  it('cannot be the one of another instance, which stays as it was', async () => {
    const instanceName = `create-token-${suffix}`;
    const res = await create({ instanceName, token: existing.token });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.json)).toContain('already used by another instance');
    expect(JSON.stringify(res.json)).not.toContain(existing.token);
    await expectUntouched(existing);
    const listed = await call(`/instance/fetchInstances?instanceName=${instanceName}`, { key: GLOBAL_API_KEY });
    expect(listed.status).toBe(404);
  });

  it('can be chosen when nobody uses it', async () => {
    const instanceName = `create-own-token-${suffix}`;
    const res = await create({ instanceName, token: `own-${suffix}` });
    try {
      expect(res.status).toBe(201);
      expect(res.json.hash).toBe(`own-${suffix}`);
    } finally {
      await deleteInstance(instanceName);
    }
  });
});

describe('the name of an instance', () => {
  it.each(['..', '.', '../..', 'x/../y', 'a/b', 'a\\b', 'a\nb'])('cannot be a path: %j', async (instanceName) => {
    const res = await create({ instanceName });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.json)).toContain('instanceName');
  });

  it.each(['Tienda Ñoño', 'loja.são-paulo_1', '..dots..'])('can have accents, spaces and dots: %s', async (name) => {
    const instanceName = `${name} ${suffix}`;
    const res = await create({ instanceName });
    expect(res.status).toBe(201);
    await deleteInstance(instanceName);
  });
});
