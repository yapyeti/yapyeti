import { afterEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  listBuckets: vi.fn(),
  makeBucket: vi.fn(async () => undefined),
  setBucketPolicy: vi.fn(async () => undefined),
}));

vi.mock('minio', () => ({
  Client: class {
    constructor() {
      return client;
    }
  },
}));

afterEach(() => vi.unstubAllEnvs());

it.each([
  ['a new bucket', []],
  ['an existing bucket', [{ name: 'files' }]],
])('never opens %s to the public', async (_case, buckets) => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('S3_ENABLED', 'true');
  vi.stubEnv('S3_BUCKET', 'files');
  client.listBuckets.mockResolvedValue(buckets);

  await import('@api/integrations/storage/s3/libs/minio.server');
  await vi.waitFor(() => expect(client.listBuckets).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(client.makeBucket).toHaveBeenCalledTimes(buckets.length ? 0 : 1);
  expect(client.setBucketPolicy).not.toHaveBeenCalled();
}, 60_000); // The first load of the module takes up to 17 s on a busy machine.
