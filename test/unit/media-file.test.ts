import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));
vi.mock('baileys', async (original) => ({
  ...((await original()) as any),
  prepareWAMessageMedia: vi.fn(async (content: any) => ({ [`${Object.keys(content)[0]}Message`]: { url: 'uploaded' } })),
}));
// The names are answered here, so the tests need no network. What is done with each address is the real thing.
vi.mock('node:dns/promises', async (original) => ({
  ...(await original<object>()),
  lookup: async (name: string, options?: { all?: boolean }) => {
    const addresses = names[name];
    if (!addresses) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
    const found = addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    return options?.all ? found : found[0];
  },
}));

import { SendMessageController } from '@api/controllers/sendMessage.controller';
import { EvolutionStartupService } from '@api/integrations/channel/evolution/evolution.channel.service';
import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

afterEach(() => vi.restoreAllMocks());

const names: Record<string, string[]> = {
  'example.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
  'inside.example.com': ['10.0.0.5'],
  'half-inside.example.com': ['93.184.215.14', 'fd00::5'],
};

const PDF = Buffer.from('%PDF-1.7 the file').toString('base64');
const number = '2001';
/** As the parser of forms gives it: the name in UTF-8, read as latin1. */
const upload = (name: string, mimetype: string) => ({
  buffer: Buffer.from(PDF, 'base64'),
  originalname: Buffer.from(name).toString('latin1'),
  mimetype,
});

/** What each channel sends of a file: its name and its type. */
const channels: Record<string, (data: object, file?: object) => Promise<{ fileName?: string; mimetype?: string }>> = {
  'WhatsApp Web': async (data, file) => {
    const service = open(BaileysStartupService, { client: {}, instance: { wuid: '1000@s.whatsapp.net' } });
    service.downloadMediaStream = async () => ({ stream: 'the file' });
    service.mediaType = async () => 'application/pdf';
    const message = await send(service, data, file);
    return Object.values(message)[0] as object;
  },
  'official API': async (data, file) => send(open(BusinessStartupService, { getIdMedia: async () => 'id' }), data, file),
  'own channel': async (data, file) => send(open(EvolutionStartupService), data, file),
};

function open(Service: any, extra: object = {}): any {
  return Object.assign(Object.create(Service.prototype), {
    logger: { error: vi.fn(), verbose: vi.fn() },
    sendMessageWithTyping: async (_number: string, message: object) => message,
    ...extra,
  });
}

/** Through the controller, as a request arrives. */
async function send(service: any, data: object, file?: object) {
  const controller = new SendMessageController({ waInstances: { a: service } } as any);
  return controller.sendMedia({ instanceName: 'a' }, { number, ...data } as any, file);
}

describe.each(Object.entries(channels))('%s, a document', (channel, sent) => {
  const document = { mediatype: 'document' };

  it.each([
    ['https://example.com/files/manual.pdf', 'manual.pdf', 'application/pdf'],
    ['https://example.com/files/manual.v2.pdf?key=a.b/c#top', 'manual.v2.pdf', 'application/pdf'],
    ['https://example.com/files/Informe%20a%C3%B1o.pdf', 'Informe año.pdf', 'application/pdf'],
  ])('from %s', async (media, fileName, mimetype) => {
    expect(await sent({ ...document, media })).toMatchObject({ fileName, mimetype });
  });

  it('from an address without an extension', async () => {
    const media = 'https://example.com/download?id=5';
    expect(await sent({ ...document, media, mimetype: 'application/pdf' })).toMatchObject({
      fileName: 'download.pdf',
      mimetype: 'application/pdf',
    });
    // WhatsApp Web asks the server of the file.
    const type = channel === 'WhatsApp Web' ? 'application/pdf' : 'application/octet-stream';
    expect((await sent({ ...document, media })).mimetype).toBe(type);
  });

  it('from an address that says what makes it, or something else', async () => {
    const pdf = { ...document, mimetype: 'application/pdf' };
    const media = 'https://example.com/download.php?id=3';
    expect(await sent({ ...pdf, media })).toMatchObject({ fileName: 'download.pdf', mimetype: 'application/pdf' });
    // Without a type, WhatsApp Web asks the server.
    expect((await sent({ ...document, media })).mimetype).toBe(
      channel === 'WhatsApp Web' ? 'application/pdf' : 'application/octet-stream',
    );
    expect(await sent({ ...pdf, media: 'https://example.com/v2.0' })).toMatchObject({ fileName: 'v2.0.pdf' });
  });

  it('from an address whose name says it, also when the type that was given is another', async () => {
    const media = 'https://example.com/data.csv';
    for (const mimetype of ['application/vnd.ms-excel', 'text/plain'])
      expect(await sent({ ...document, media, mimetype })).toMatchObject({ fileName: 'data.csv', mimetype: 'text/csv' });
  });

  it.each([
    ['a name of the internal network', 'inside.example.com', 'internal network address'],
    ['a name with one address outside and one inside', 'half-inside.example.com', 'internal network address'],
    ['the machine itself', '127.0.0.1', 'internal network address'],
    ['the machine itself, in IPv6', '[::1]', 'internal network address'],
    ['a name that does not exist', 'missing.example.com', 'could not be resolved'],
  ])('is not taken from %s', async (_what, host, why) => {
    const refused = { status: 400, message: [expect.stringContaining(why)] };
    await expect(sent({ ...document, media: `https://${host}/manual.pdf` })).rejects.toMatchObject(refused);
  });

  it('uploaded, with the name of the file and its accents', async () => {
    const file = upload('Año nuevo.pdf', 'application/pdf');
    const expected = { fileName: 'Año nuevo.pdf', mimetype: 'application/pdf' };
    expect(await sent(document, file)).toMatchObject(expected);
    expect(await sent({ ...document, fileName: '' }, file)).toMatchObject(expected);
    expect(await sent({ ...document, fileName: 'other.docx' }, file)).toMatchObject({
      fileName: 'other.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  });

  it('whose name says nothing uses the type that was given', async () => {
    const asked = { ...document, media: PDF, fileName: 'contract' };
    expect(await sent({ ...asked, mimetype: 'application/pdf' })).toMatchObject({ mimetype: 'application/pdf' });
    expect(await sent(asked)).toMatchObject({ fileName: 'contract', mimetype: 'application/octet-stream' });
  });

  it('with a name keeps the type of its extension', async () => {
    const asked = { ...document, media: PDF, fileName: 'list.csv', mimetype: 'application/pdf' };
    expect(await sent(asked)).toMatchObject({ fileName: 'list.csv', mimetype: 'text/csv' });
  });
});

describe.each(Object.entries(channels))('%s, the rest', (_channel, sent) => {
  it('an audio that is uploaded', async () => {
    expect((await sent({ mediatype: 'audio' }, upload('note.ogg', 'audio/ogg'))).mimetype).toBe('audio/ogg');
    expect((await sent({ mediatype: 'audio' }, upload('note', 'audio/ogg'))).mimetype).toBe('audio/ogg');
  });

  it('an audio whose name is also of a video is the audio that was said', async () => {
    for (const [name, type] of [['nota.webm', 'audio/webm'], ['nota.mp4', 'audio/mp4']])
      expect((await sent({ mediatype: 'audio' }, upload(name, type))).mimetype).toBe(type);
    expect((await sent({ mediatype: 'audio', mimetype: 'audio/webm' }, upload('nota.webm', 'video/webm'))).mimetype).toBe('audio/webm');
  });

  it('a photo or a video without a name keeps the type that was given, if WhatsApp takes it', async () => {
    const media = Buffer.from('video').toString('base64');
    const video = await sent({ mediatype: 'video', media, mimetype: 'video/quicktime' });
    expect(video).toMatchObject({ fileName: 'video.mp4', mimetype: 'video/mp4' });
    expect((await sent({ mediatype: 'video', media, mimetype: 'video/3gpp' })).mimetype).toBe('video/3gpp');
    if (_channel === 'WhatsApp Web') return; // It turns every photo into a JPEG.
    const photo = { mediatype: 'image', media };
    expect((await sent({ ...photo, mimetype: 'image/jpeg' })).mimetype).toBe('image/jpeg');
    expect((await sent({ ...photo, mimetype: 'image/webp' })).mimetype).toBe('image/png');
    expect((await sent(photo)).mimetype).toBe('image/png');
    expect((await sent({ ...photo, mimetype: 'application/pdf' })).mimetype).toBe('image/png');
  });

  it('a video is an MP4 also when its name does not say it', async () => {
    const media = Buffer.from('video').toString('base64');
    expect((await sent({ mediatype: 'video', media })).mimetype).toBe('video/mp4');
    expect((await sent({ mediatype: 'video', media, fileName: 'clip' })).mimetype).toBe('video/mp4');
  });
});
