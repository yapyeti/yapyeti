import { expect, it, vi } from 'vitest';

const { presigned } = vi.hoisted(() => ({ presigned: vi.fn() }));
vi.mock('@api/server.module', () => ({}));
vi.mock('@api/integrations/storage/s3/libs/minio.server', () => ({ getObjectUrl: presigned }));

import { S3Service } from '@api/integrations/storage/s3/services/s3.service';
import { s3Schema, s3UrlSchema } from '@api/integrations/storage/s3/validate/s3.schema';
import { validate } from 'jsonschema';

const findMany = vi.fn(async (_query: any) => [{ id: '5', fileName: 'photo.jpg' }]);
const service = new S3Service({ instance: { findUnique: async () => ({ id: 'id-a' }) }, media: { findMany } } as any);
const a = { instanceName: 'a' };

it('finds the files of a message by its id, which is a text', async () => {
  const messageId = 'cm4x0message';
  expect(validate({ messageId }, s3Schema).valid).toBe(true);
  expect(validate({ messageId: 7 }, s3Schema).valid).toBe(true);
  expect(validate({ messageId: '' }, s3Schema).valid).toBe(false);
  await service.getMedia(a, { messageId });
  expect(findMany.mock.calls[0][0].where).toMatchObject({ instanceId: 'id-a', messageId });
});

it.each([3600, '3600'])('gives a link that lasts %j seconds, as a number for the storage', async (expiry) => {
  expect(validate({ id: '5', expiry }, s3UrlSchema).valid).toBe(true);
  await service.getMediaUrl(a, { id: '5', expiry });
  expect(presigned).toHaveBeenLastCalledWith('photo.jpg', 3600);
});

it('leaves the usual time when nobody says it', async () => {
  await service.getMediaUrl(a, { id: '5' });
  expect(presigned).toHaveBeenLastCalledWith('photo.jpg', undefined);
});

it.each([0, '0', 604801, -1])('says that %j seconds cannot be', async (expiry) => {
  await expect(service.getMediaUrl(a, { id: '5', expiry })).rejects.toMatchObject({ status: 400 });
});
