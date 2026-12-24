import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { call, createInstance, deleteInstance, type TestInstance, uniqueSuffix } from './client';
import { databaseClient, GLOBAL_API_KEY } from './env';

const suffix = uniqueSuffix();
const db = databaseClient();
// The route only accepts ids that contain a digit.
const media = { a: `media-1a-${suffix}`, b: `media-1b-${suffix}` };

let a: TestInstance;
let b: TestInstance;

async function seedMedia(instance: TestInstance, id: string) {
  await db.query(
    `INSERT INTO "Message" (id, key, "messageType", message, "messageTimestamp", source, "instanceId")
     VALUES ($1, '{}', 'imageMessage', '{}', 1, 'unknown', $2)`,
    [`message-${id}`, instance.id],
  );
  await db.query(
    `INSERT INTO "Media" (id, "fileName", type, mimetype, "messageId", "instanceId")
     VALUES ($1::text, $1::text || '.jpg', 'image', 'image/jpeg', $2, $3)`,
    [id, `message-${id}`, instance.id],
  );
}

const getMedia = (key: string, body: Record<string, unknown> = {}) => call(`/s3/getMedia/${a.name}`, { key, body });
const ids = (json: any): string[] => (Array.isArray(json) ? json.map(({ id }) => id) : []);

beforeAll(async () => {
  await db.connect();
  a = await createInstance(`s3-a-${suffix}`);
  b = await createInstance(`s3-b-${suffix}`);
  await seedMedia(a, media.a);
  await seedMedia(b, media.b);
});

afterAll(async () => {
  await deleteInstance(a.name);
  await deleteInstance(b.name);
  await db.end();
});

describe('stored media', () => {
  it('lists only the files of its own instance', async () => {
    expect(ids((await getMedia(a.token)).json)).toEqual([media.a]);
    expect(ids((await getMedia(GLOBAL_API_KEY)).json)).toEqual([media.a]);
  });

  it('ignores an instance or a relation sent in the body', async () => {
    expect(ids((await getMedia(a.token, { instanceId: b.id })).json)).toEqual([media.a]);
    expect(ids((await getMedia(a.token, { OR: [{ instanceId: b.id }] })).json)).toEqual([media.a]);
    expect(ids((await getMedia(a.token, { Instance: { name: b.name } })).json)).toEqual([media.a]);
  });

  it('does not sign the file of another instance', async () => {
    const res = await call(`/s3/getMediaUrl/${a.name}`, { key: a.token, body: { id: media.b } });
    expect(res.status).toBe(400);
  });

  it('signs its own file and keeps the documented filters', async () => {
    const res = await call(`/s3/getMediaUrl/${a.name}`, { key: a.token, body: { id: media.a } });
    expect(res.status).toBe(200);
    expect(res.json.mediaUrl).toContain(`${media.a}.jpg`);

    expect(ids((await getMedia(a.token, { id: media.a, type: 'image' })).json)).toEqual([media.a]);
    expect((await getMedia(a.token, { type: 'video' })).status).toBe(400);
  });
});
