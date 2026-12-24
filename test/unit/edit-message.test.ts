import { Readable } from 'stream';
import { describe, expect, it, vi } from 'vitest';

const { read, decrypt } = vi.hoisted(() => ({ read: vi.fn(), decrypt: vi.fn() }));
vi.mock('baileys', async (original) => ({
  ...((await original()) as any),
  getHttpStream: read,
  downloadMediaMessage: decrypt,
}));
vi.mock('@api/server.module', () => ({}));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { updateMessageSchema } from '@validate/chat.schema';
import { validate } from 'jsonschema';

const number = '34600000001';
const key = { id: 'MESSAGE', remoteJid: `${number}@s.whatsapp.net`, fromMe: true };

it('an edition carries the text and the message it changes, and nothing else of the request', async () => {
  const sendMessage = vi.fn(async () => undefined);
  const service = Object.assign(Object.create(BaileysStartupService.prototype), {
    logger: { error: vi.fn() },
    configService: { get: () => ({ SAVE_DATA: { NEW_MESSAGE: false } }) },
    client: { sendMessage },
  });

  await service.updateMessage({
    number,
    text: 'new text',
    document: { url: 'https://files.example.com/a.pdf' },
    key: { ...key, extra: 'value' },
  } as any);

  expect(sendMessage).toHaveBeenCalledWith(key.remoteJid, { text: 'new text', edit: key });
});

it('an edition needs a number, a text and a message', () => {
  expect(validate({ number, text: 'new text', key }, updateMessageSchema).valid).toBe(true);
  expect(validate({ number, key }, updateMessageSchema).valid).toBe(false);
  expect(validate({ number, text: '', key }, updateMessageSchema).valid).toBe(false);
  expect(validate({ text: 'new text', key }, updateMessageSchema).valid).toBe(false);
  expect(validate({ number, text: 'new text' }, updateMessageSchema).valid).toBe(false);
});

describe('the edition of a stored photo or video', () => {
  const edit = async (messageType: string, media: Record<string, unknown>) => {
    const sendMessage = vi.fn(async () => undefined);
    read.mockReset().mockImplementation(async () => Readable.from([Buffer.from('as it is kept')]));
    decrypt.mockReset().mockImplementation(async () => Readable.from([Buffer.from('the photo')]));
    const stored = { key, messageType, message: { [messageType]: media }, messageTimestamp: Date.now() / 1000 };
    const service = Object.assign(Object.create(BaileysStartupService.prototype), {
      logger: { error: vi.fn() },
      configService: { get: () => ({ SAVE_DATA: { NEW_MESSAGE: true } }) },
      findStoredMessage: async () => stored,
      client: { sendMessage },
    });
    const error = await service.updateMessage({ number, text: 'new text', key }).then(
      () => undefined,
      (failure: any) => failure,
    );
    return { sendMessage, error };
  };

  it.each([
    ['imageMessage', 'image', 'https://mmg.whatsapp.net/v/t62.7118-24/1_n.enc?ccb=11-4&oh=01_A&oe=6&_nc_sid=5e03e0&mms3=true'],
    ['videoMessage', 'video', 'https://media-mad1-1.cdn.whatsapp.net/v/t62.7161-24/2_n.enc?ccb=11-4'],
  ])('changes the text of a %s', async (type, kind, url) => {
    const media = { url, mimetype: 'image/jpeg', caption: 'old' };
    const sends = (file: string) => [key.remoteJid, { [kind]: Buffer.from(file), caption: 'new text', edit: key }];
    // The key as the database gives it, and as text.
    for (const mediaKey of [{ 0: 1, 1: 2, 2: 3 }, 'AQID']) {
      const { sendMessage, error } = await edit(type, { ...media, mediaKey });
      expect(error).toBeUndefined();
      expect(sendMessage.mock.calls).toEqual([sends('the photo')]);
      expect([...decrypt.mock.calls[0][0].message[type].mediaKey]).toEqual([1, 2, 3]);
      expect(read).not.toHaveBeenCalled();
    }

    // The file of a channel is kept without encryption.
    for (const mediaKey of [undefined, {}, '']) {
      const { sendMessage } = await edit(type, { ...media, mediaKey });
      expect(sendMessage.mock.calls).toEqual([sends('as it is kept')]);
      expect(read).toHaveBeenCalledExactlyOnceWith(url, expect.anything());
      expect(decrypt).not.toHaveBeenCalled();
    }
  });

  it.each(['imageMessage', 'videoMessage'])('is refused when the file of the %s is not in WhatsApp', async (type) => {
    for (const url of [
      'http://mmg.whatsapp.net/a.enc',
      'https://files.example.com/a.enc',
      'https://mmg.whatsapp.net.example.com/a.enc',
      'https://mmg.whatsapp.net:8443/a.enc',
      'https://user@mmg.whatsapp.net/a.enc',
      { href: 'https://mmg.whatsapp.net/a.enc' },
      undefined,
    ]) {
      const { sendMessage, error } = await edit(type, { url, caption: 'old' });
      expect(sendMessage, String(url)).not.toHaveBeenCalled();
      expect(read, String(url)).not.toHaveBeenCalled();
      expect(error?.message, String(url)).toBeDefined();
      expect(error.status, String(url)).toBe(400);
    }
  });

  it('asks for the address as it was checked, and goes from there only to a server of WhatsApp', async () => {
    await edit('imageMessage', { url: ' https://mmg.whatsapp.net/a.enc' });
    const [url, { isAllowedRedirect }] = read.mock.calls[0];
    expect(url).toBe('https://mmg.whatsapp.net/a.enc');
    expect(isAllowedRedirect(new URL('https://media-mad1-1.cdn.whatsapp.net/a.enc'))).toBe(true);
    expect(isAllowedRedirect(new URL('https://files.example.com/a.enc'))).toBe(false);
  });
});
