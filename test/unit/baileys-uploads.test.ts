import { spawnSync } from 'node:child_process';

import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));
vi.mock('baileys', async (original) => ({
  ...((await original()) as any),
  prepareWAMessageMedia: vi.fn(async () => ({ videoMessage: { url: 'uploaded' } })),
}));

import { GroupController } from '@api/controllers/group.controller';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const hasFfmpeg = spawnSync(ffmpeg, ['-version']).status === 0;
const GROUP = '120363000000000001@g.us';

function newService(extra: any = {}) {
  return Object.assign(Object.create(BaileysStartupService.prototype), {
    instance: { wuid: '1000@s.whatsapp.net' },
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    sendMessageWithTyping: vi.fn(async (_number: string, message: any) => message),
    ...extra,
  }) as any;
}

it.each([false, true])('sends a sticker uploaded as a file (as it is: %s)', async (notConvertSticker) => {
  const service = newService();
  const picture = sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } });
  const file = { buffer: await (notConvertSticker ? picture.webp() : picture.png()).toBuffer() };
  const { sticker } = await service.mediaSticker({ number: '2001', notConvertSticker }, file);
  expect((await sharp(sticker).metadata()).format).toBe('webp');
});

it('sends the sticker of an address as it is', async () => {
  const service = newService({ downloadMediaBuffer: vi.fn(async () => Buffer.from('downloaded')), imageAgents: () => ({}) });
  const { sticker } = await service.mediaSticker({ number: '2001', sticker: 'https://example.com/a.webp', notConvertSticker: true });
  expect(sticker.toString()).toBe('downloaded');
});

it('converts a sticker whose form says "false"', async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
    .png()
    .toBuffer();
  const data = { number: '2001', notConvertSticker: 'false' };
  const { sticker } = await newService().mediaSticker(data, { buffer: png });
  expect((await sharp(sticker).metadata()).format).toBe('webp');
  expect((await newService().mediaSticker({ ...data, notConvertSticker: 'true' }, { buffer: png })).sticker).toEqual(
    png,
  );
});

it.skipIf(!hasFfmpeg)('sends a video note by its address, with how long it lasts', async () => {
  const args = '-v error -f lavfi -i color=red:s=32x32:d=2 -movflags frag_keyframe+empty_moov -f mp4 pipe:1'.split(' ');
  const video = spawnSync(ffmpeg, args).stdout;
  const service = newService({
    client: { waUploadToServer: vi.fn() },
    downloadMediaBuffer: vi.fn(async () => video),
    downloadMediaStream: vi.fn(),
  });
  const sent = await service.ptvMessage({ number: '2001', video: 'https://files.example.com/note.mp4' });
  expect(sent.ptvMessage).toMatchObject({ url: 'uploaded', seconds: 2 });
  expect(service.downloadMediaBuffer).toHaveBeenCalledTimes(1);
  // The same one in base64.
  const { ptvMessage } = await service.ptvMessage({ number: '2001', video: video.toString('base64') });
  expect(ptvMessage.seconds).toBe(2);
});

describe('creating a group', () => {
  const create = { subject: 'Team', description: 'About us', participants: ['2001'], promoteParticipants: true };
  const client = (extra: any = {}) => ({
    groupCreate: vi.fn(async () => ({ id: GROUP, subject: 'Team', participants: [] as any[] })),
    groupUpdateDescription: vi.fn(async () => undefined),
    groupMetadata: vi.fn(async () => ({ id: GROUP, subject: 'Team', desc: 'About us' })),
    ...extra,
  });
  const service = (extra: any) =>
    newService({
      client: extra,
      whatsappNumber: async () => [{ exists: true, jid: '2001@s.whatsapp.net' }],
      updateGParticipant: vi.fn(async () => ({})),
    });

  it('answers the group as before when everything works', async () => {
    expect(await service(client()).createGroup(create)).toEqual({ id: GROUP, subject: 'Team', desc: 'About us' });
  });

  it('answers the group that exists, and what was left undone', async () => {
    const refuse = vi.fn(async () => {
      throw new Error('Timed Out');
    });
    const broken = service(client({ groupUpdateDescription: refuse, groupMetadata: refuse }));
    expect(await broken.createGroup(create)).toMatchObject({
      id: GROUP,
      warnings: ['The description was not set', 'The group could not be read again'],
    });
    expect(broken.updateGParticipant).toHaveBeenCalledTimes(1);
  });

  it('sets the picture, and says so if it could not', async () => {
    const picture = Buffer.from('a picture');
    const profilePicture = `data:image/png;base64,${picture.toString('base64')}`;
    const updateProfilePicture = vi.fn(async () => undefined);
    const group = await service(client({ updateProfilePicture })).createGroup({ ...create, profilePicture });
    expect(updateProfilePicture).toHaveBeenCalledWith(GROUP, picture);
    expect(group).not.toHaveProperty('warnings');

    const broken = service(client({ updateProfilePicture }));
    expect(await broken.createGroup({ ...create, profilePicture: 'not a picture' })).toMatchObject({
      id: GROUP,
      warnings: ['The picture was not set'],
    });
  });

  it.each(['https://127.0.0.1/x.png', 'data:;base64,https://127.0.0.1/x.png'])('creates the group, and does not ask %s', async (profilePicture) => {
    const one = service(client());
    one.updateGroupPicture = vi.fn();
    const controller = new GroupController({ waInstances: { a: one } } as any);
    const group = await controller.createGroup({ instanceName: 'a' }, { ...create, profilePicture });
    expect(group).toMatchObject({ id: GROUP, warnings: ['The picture was not set'] });
    expect(one.updateGroupPicture).not.toHaveBeenCalled();
  });

  it('answers an error when the group was not created', async () => {
    const groupCreate = vi.fn(async () => {
      throw new Error('not-authorized');
    });
    await expect(service(client({ groupCreate })).createGroup(create)).rejects.toMatchObject({ status: 500 });
  });
});

it('looks up only the ids of the history that arrives', async () => {
  const findMany = vi.fn(async ({ where }: any) =>
    where.OR.slice(0, 1).map(({ key }: any) => ({ key: { id: key.equals } })),
  );
  const configService = { get: () => ({ PROVIDER: 'postgresql' }) };
  const service = newService({ configService, prismaRepository: { message: { findMany } } });
  service.instance.id = 'instance';
  const ids = Array.from({ length: 501 }, (_, index) => `ID-${index}`);
  expect([...(await service.storedIds(ids))]).toEqual(['ID-0', 'ID-500']);
  expect(findMany.mock.calls.map(([{ where }]: any) => where.OR.length)).toEqual([500, 1]);
  expect((await service.storedIds([])).size).toBe(0);
  expect(findMany).toHaveBeenCalledTimes(2);
});

it('looks up a whole batch in MySQL reading each message once', async () => {
  const $queryRaw = vi.fn(async (_sql: TemplateStringsArray, _instance: string, some: any) => [{ id: some.values[0] }]);
  const configService = { get: () => ({ PROVIDER: 'mysql' }) };
  const service = newService({ configService, prismaRepository: { $queryRaw } });
  service.instance.id = 'instance';
  const ids = Array.from({ length: 501 }, (_, index) => `ID-${index}`);
  expect([...(await service.storedIds(ids))]).toEqual(['ID-0']);
  expect($queryRaw.mock.calls.map(([, instance, some]) => [instance, some.values.length])).toEqual([['instance', 501]]);
});

it('finds a message by its id without sorting in the database', async () => {
  const ours = { key: { id: 'X', fromMe: true, remoteJid: '2001@s.whatsapp.net' } };
  const theirs = { key: { id: 'X', fromMe: false, remoteJid: '2002@s.whatsapp.net' } };
  const queries: string[] = [];
  const $queryRaw = vi.fn(async (sql: TemplateStringsArray) => {
    queries.push(sql.join('?'));
    return [theirs, ours];
  });
  for (const PROVIDER of ['mysql', 'postgresql']) {
    const service = newService({ configService: { get: () => ({ PROVIDER }) }, prismaRepository: { $queryRaw } });
    service.phoneOfLid = async () => null;
    expect(await service.findStoredMessage('X', ours.key)).toBe(ours);
    // Whoever gives only the side still gets the message of that side.
    expect(await service.findStoredMessage('X', { id: 'X', fromMe: true, remoteJid: '2003@s.whatsapp.net' })).toBe(
      ours,
    );
  }
  expect(queries.join()).not.toMatch(/ORDER BY/i);
});
