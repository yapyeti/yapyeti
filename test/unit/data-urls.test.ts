import sharp from 'sharp';
import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));
vi.mock('baileys', async (original) => ({
  ...((await original()) as any),
  prepareWAMessageMedia: vi.fn(async ({ image }: any) => ({ imageMessage: { url: 'uploaded', fileLength: image.length } })),
}));

import { ChatController } from '@api/controllers/chat.controller';
import { GroupController } from '@api/controllers/group.controller';
import { SendMessageController } from '@api/controllers/sendMessage.controller';
import { mediaContents } from '@api/integrations/channel/whatsapp/features/media.content';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

const FILE = Buffer.from('the file').toString('base64');
const a = { instanceName: 'a' };

/** The method of the channel that each request ends in, with what reaches it. */
const requests: Record<string, (media: string, instances: any) => Promise<unknown>> = {
  mediaMessage: (media, m) => new SendMessageController(m).sendMedia(a, { mediatype: 'image', media } as any),
  ptvMessage: (video, m) => new SendMessageController(m).sendPtv(a, { video } as any),
  mediaSticker: (sticker, m) => new SendMessageController(m).sendSticker(a, { sticker } as any),
  audioWhatsapp: (audio, m) => new SendMessageController(m).sendWhatsAppAudio(a, { audio } as any),
  productMessage: (productImage, m) => new SendMessageController(m).sendProduct(a, { productImage } as any),
  statusMessage: (content, m) => new SendMessageController(m).sendStatus(a, { type: 'image', content } as any),
  updateProfilePicture: (picture, m) => new ChatController(m).updateProfilePicture(a, { number: '', picture }),
  updateGroupPicture: (image, m) => new GroupController(m).updateGroupPicture({ ...a } as any, { groupJid: 'g', image }),
};

const reached = async (method: string, media: string) => {
  const channel = { [method]: vi.fn() };
  await requests[method](media, { waInstances: { a: channel } });
  const [given] = channel[method].mock.calls[0];
  return typeof given === 'string' ? given : Object.values(given).find((value) => [FILE, media].includes(value as string));
};

it.each(Object.keys(requests))('%s gets the file alone, however it was given', async (method) => {
  for (const type of ['image/png', 'audio/ogg;codecs=opus', 'text/plain;charset=utf-8;name=a%20b.txt', ''])
    expect(await reached(method, `data:${type};base64,${FILE}`)).toBe(FILE);
  expect(await reached(method, FILE)).toBe(FILE);
});

it.each(Object.keys(requests))('%s refuses an internal address behind the type of a file', async (method) => {
  const channel = { [method]: vi.fn() };
  const instances: any = { waInstances: { a: channel } };
  const media = 'data:;base64,https://127.0.0.1/x';
  await expect(requests[method](media, instances)).rejects.toMatchObject({ status: 400 });
  expect(channel[method]).not.toHaveBeenCalled();
});

it('a text that looks like a file is published as it is', async () => {
  const statusMessage = vi.fn();
  const content = `data:image/png;base64,${FILE}`;
  const controller = new SendMessageController({ waInstances: { a: { statusMessage } } } as any);
  await controller.sendStatus(a, { type: 'text', content } as any);
  expect(statusMessage.mock.calls[0][0].content).toBe(content);
});

it('a data address that is not in base64 is still refused', async () => {
  await expect(reached('mediaMessage', 'data:text/plain,hello')).rejects.toMatchObject({ status: 400 });
});

it('the images of an album, of a button and of a card', async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  const image = `data:image/png;base64,${png.toString('base64')}`;
  expect(await mediaContents([{ mediatype: 'image', media: image }])).toHaveLength(1);

  const service: any = Object.assign(Object.create(BaileysStartupService.prototype), {
    mapType: new Map(),
    ...{ client: {}, instance: { wuid: '1000@s.whatsapp.net' }, logger: { error: vi.fn(), verbose: vi.fn() } },
    sendMessageWithTyping: async (_number: string, message: any) => message,
  });
  const buttons = [{ type: 'reply', displayText: 'Yes', id: 'yes' }];
  const sent = await service.buttonMessage({ number: '2001', title: 'T', thumbnailUrl: image, buttons });
  expect(sent.interactiveMessage.header.imageMessage.url).toBe('uploaded');
  await service.carouselMessage({ number: '2001', body: 'B', cards: [{ body: 'one', imageUrl: image, buttons }] });
});
