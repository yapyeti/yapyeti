import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';

import { EventEmitter2 } from 'eventemitter2';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

/** As much of S3 as listing by prefix, in pages, and deleting several at once need. */
const PAGE = 1000;
let stored = new Set<string>();
let refuses = false;
/** A file that cannot be deleted, such as one with a lock. */
let locked: string;
let server: Server;
const tag = (body: string, name: string) =>
  [...body.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1]);

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://s3');
    res.setHeader('content-type', 'application/xml');
    if (url.pathname === '/')
      return res.end(
        '<ListAllMyBucketsResult><Buckets><Bucket><Name>files</Name></Bucket></Buckets></ListAllMyBucketsResult>',
      );
    if (refuses) return res.writeHead(403).end('<Error><Code>AccessDenied</Code><Message>no</Message></Error>');
    if (req.method === 'POST' && url.searchParams.has('delete')) {
      const kept = tag(body, 'Key').filter((key) => key === locked);
      for (const key of tag(body, 'Key')) if (key !== locked) stored.delete(key);
      const errors = kept.map((key) => `<Error><Key>${key}</Key><Code>AccessDenied</Code><Message>no</Message></Error>`);
      return res.end(`<DeleteResult>${errors.join('')}</DeleteResult>`);
    }
    const after = url.searchParams.get('continuation-token') ?? '';
    const names = [...stored].filter((name) => name.startsWith(url.searchParams.get('prefix')) && name > after).sort();
    const page = names.slice(0, PAGE);
    const more = names.length > PAGE;
    res.end(
      `<ListBucketResult><Name>files</Name><IsTruncated>${more}</IsTruncated>` +
        (more ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : '') +
        page
          .map(
            (name) =>
              `<Contents><Key>${name}</Key><Size>1</Size><ETag>"x"</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>`,
          )
          .join('') +
        '</ListBucketResult>',
    );
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  Object.assign(process.env, {
    S3_ENABLED: 'true',
    S3_ENDPOINT: '127.0.0.1',
    S3_PORT: String((server.address() as AddressInfo).port),
    S3_USE_SSL: 'false',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'files',
    S3_ACCESS_KEY: 'test',
    S3_SECRET_KEY: 'test',
  });
});
afterAll(() => void server.close());

let logged = '';
beforeEach(() => {
  logged = '';
  refuses = false;
  locked = undefined;
  vi.spyOn(console, 'log').mockImplementation((...args) => void (logged += args.map((arg) => inspect(arg)).join(' ')));
});

const OTHERS = [
  'evolution-api/one-more/1@s.whatsapp.net/imageMessage/a.jpg',
  'evolution-api/messages/one_x_1.json',
  'one/backup.zip',
];

/** Deletes the instance `one` as the API does. */
async function removeOne() {
  const { WAMonitoringService } = await import('@api/services/monitor.service');
  const { ConfigService } = await import('@config/env.config');
  const gone: string[] = [];
  const row = async () => ({ id: 'one', name: 'shop' });
  const instance = { findFirst: row, update: row, delete: async ({ where }: any) => gone.push(where.name) };
  const table = { deleteMany: async () => ({ count: 0 }) };
  const prisma = new Proxy({}, { get: (_target, model) => (model === 'instance' ? instance : table) });
  const events = new EventEmitter2();
  new WAMonitoringService(
    events,
    new ConfigService(),
    prisma as any,
    {} as any,
    { delete: vi.fn() } as any,
    {} as any,
    {} as any,
  );
  await events.emitAsync('remove.instance', 'shop');
  return gone;
}

it('deleting an instance deletes its files, thousands too, and leaves the ones of the others', async () => {
  const own = Array.from({ length: 2500 }, (_, n) => `evolution-api/one/1@s.whatsapp.net/imageMessage/${n}.jpg`);
  stored = new Set([...own, ...OTHERS]);

  expect(await removeOne()).toEqual(['shop']);
  await vi.waitFor(() => expect([...stored].sort()).toEqual([...OTHERS].sort()), { timeout: 5000 });
  await vi.waitFor(() => expect(logged).toContain('2500 files deleted'));
});

it('a storage that refuses does not keep the instance, and the log says what is left', async () => {
  stored = new Set(['evolution-api/one/a.jpg', ...OTHERS]);
  refuses = true;

  expect(await removeOne()).toEqual(['shop']);
  await vi.waitFor(() => expect(logged).toContain('evolution-api/one/'));
  expect(stored.size).toBe(4);
});

it('a file that the storage keeps is not counted as deleted, and the log says where it is', async () => {
  locked = 'evolution-api/one/locked.jpg';
  stored = new Set([locked, 'evolution-api/one/a.jpg', ...OTHERS]);

  expect(await removeOne()).toEqual(['shop']);
  await vi.waitFor(() => expect(logged).toMatch(/still in S3, in evolution-api\/one\/.*1 files were refused: AccessDenied/));
  expect([...stored].sort()).toEqual([locked, ...OTHERS].sort());
  expect(logged).not.toContain('files deleted');
});

it.each(['', undefined, '..', 'a/b', '../one'])('nothing is deleted for %j, which is not an id', async (id) => {
  const { deleteInstanceFiles } = await import('@api/integrations/storage/s3/libs/minio.server');
  stored = new Set(OTHERS);
  await expect(deleteInstanceFiles(id)).rejects.toThrow('Not the id');
  expect(stored.size).toBe(3);
});
