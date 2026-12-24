import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { type AddressInfo, connect } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { EvolutionStartupService } from '@api/integrations/channel/evolution/evolution.channel.service';
import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { DifyService } from '@api/integrations/chatbot/dify/services/dify.service';
import { EvoaiService } from '@api/integrations/chatbot/evoai/services/evoai.service';
import { EvolutionBotService } from '@api/integrations/chatbot/evolutionBot/services/evolutionBot.service';
import { FlowiseService } from '@api/integrations/chatbot/flowise/services/flowise.service';
import { N8nService } from '@api/integrations/chatbot/n8n/services/n8n.service';
import { TypebotService } from '@api/integrations/chatbot/typebot/services/typebot.service';
import { configService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { errorNotice, sendToErrorsWebhook } from '@utils/errorsWebhook';
import { fetchLinkPreview, fetchUrlInfo } from '@utils/linkPreview';
import { botRequest, mediaRequest, textRequest } from '@utils/outboundHttp';
import axios from 'axios';
import sharp from 'sharp';

const MB = 1024 * 1024;
let cleanups: Array<() => unknown> = [];
let logged = '';

beforeEach(() => {
  logged = '';
  vi.spyOn(console, 'log').mockImplementation((...args) => void (logged += JSON.stringify(args)));
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
    key === 'OUTBOUND' ? { ALLOW_PRIVATE_NETWORK: true } : get(key)) as any);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete process.env.MEDIA_MAX_MB;
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function start(listener: RequestListener) {
  const server = createServer(listener).listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

/** A server whose answer never ends. */
async function endless(type = 'application/json') {
  const state = { sent: 0, isOpen: true };
  const { url } = await start((_req, res) => {
    res.setHeader('content-type', type);
    res.on('close', () => (state.isOpen = false)).on('error', () => undefined);
    const more = () => {
      if (res.destroyed) return;
      state.sent += 64 * 1024;
      if (res.write(Buffer.alloc(64 * 1024, 97))) setImmediate(more);
      else res.once('drain', more);
    };
    more();
  });
  return { url, state };
}

function service(extra = {}) {
  const fake = Object.create(BaileysStartupService.prototype);
  return Object.assign(fake, {
    instance: { name: 'limits' },
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    localSettings: {},
    client: { waUploadToServer: async () => ({ mediaUrl: 'https://mmg.example.test/x', directPath: '/x' }) },
    ...extra,
  });
}

describe('the server of a bot', () => {
  const ask = (Service: any, bot: object) => {
    const bots = new Service({ waInstances: {} }, { integrationSession: {} }, configService, {});
    bots.sendMessageWhatsApp = vi.fn();
    const session = { id: 's', sessionId: 's' };
    return bots.sendMessageToBot({ instanceName: 'a' }, session, {}, bot, '1@s.whatsapp.net', 'name', 'hello');
  };
  it.each<[string, (url: string) => Promise<unknown>]>([
    ['Evolution Bot', (url) => ask(EvolutionBotService, { apiUrl: url })],
    ['n8n', (url) => ask(N8nService, { webhookUrl: url })],
    ['Dify', (url) => ask(DifyService, { botType: 'chatBot', apiUrl: url })],
    ['Flowise', (url) => ask(FlowiseService, { apiUrl: url })],
    ['EvoAI', (url) => ask(EvoaiService, { agentUrl: url })],
    [
      'Typebot',
      (url) =>
        new TypebotService(
          { waInstances: {} } as any,
          configService,
          { integrationSession: { create: async () => ({ id: 's' }), deleteMany: async () => ({ count: 1 }) } } as any,
          {} as any,
        ).createNewSession({ instanceName: 'a' } as any, { url, typebot: 'bot', remoteJid: '1@s.whatsapp.net' }),
    ],
  ])('cannot answer without an end: %s', async (_name, run) => {
    const { url, state } = await endless();
    await run(url).catch(() => undefined);
    await vi.waitFor(() => expect(state.isOpen).toBe(false));
    expect(state.sent).toBeGreaterThan(0);
    expect(state.sent).toBeLessThan(40 * MB);
  });
});

describe('the time of a request', () => {
  const seconds = (run: () => unknown) => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    run();
    return timeout.mock.calls.at(-1)[0] / 1000;
  };

  it('has room for the largest file at 2 Mbit/s', () => {
    expect(seconds(mediaRequest)).toBe(800);
    process.env.MEDIA_MAX_MB = '2000';
    expect(seconds(mediaRequest)).toBe(8000);
    process.env.MEDIA_MAX_MB = '10';
    expect(seconds(mediaRequest)).toBe(300);
    process.env.MEDIA_MAX_MB = '99999999';
    expect(() => mediaRequest()).not.toThrow();
  });

  it.each([
    ['a bot', botRequest],
    ['media', mediaRequest],
    ['a list', textRequest],
  ])('ends also when the server sends a little now and then: %s', async (_name, options) => {
    const late = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    const { url } = await start((_req, res) => {
      const timer = setInterval(() => res.write('a'), 20);
      res.on('close', () => clearInterval(timer));
    });
    const request = axios.get(url, options());
    setTimeout(() => late.abort(), 200);
    await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  });
});

describe('the external audio converter', () => {
  const convert = (Channel: any, url: string) => {
    const channel = Object.create(Channel.prototype);
    const logger = { log: vi.fn(), error: vi.fn(), verbose: vi.fn() };
    const getIdMedia = async () => 'media-id';
    Object.assign(channel, { logger, getIdMedia, configService: { get: () => ({ API_URL: url, API_KEY: 'key' }) } });
    return channel.processAudio(Buffer.from('audio').toString('base64'), '1', null);
  };
  const says = (text: string) => (error: any) => `${error.message}`.includes(text);
  const channels: [string, any][] = [
    ['Baileys', BaileysStartupService],
    ['Meta', BusinessStartupService],
    ['Evolution', EvolutionStartupService],
  ];
  afterEach(() => {
    delete process.env.AUDIO_CONVERSION_TIMEOUT_SECONDS;
    delete process.env.AUDIO_CONVERSION_MAX_MB;
  });

  it.each(channels)('%s does not wait for ever for one that does not answer', async (_name, Channel) => {
    process.env.AUDIO_CONVERSION_TIMEOUT_SECONDS = '0.3';
    let isClosed = false;
    const { url } = await start((req) => void req.resume().socket.on('close', () => (isClosed = true)));
    await expect(convert(Channel, url)).rejects.toSatisfy(says('The audio converter did not answer in time'));
    await vi.waitFor(() => expect(isClosed).toBe(true));
  });

  it.each(channels)('%s does not read an answer without an end', async (_name, Channel) => {
    process.env.AUDIO_CONVERSION_MAX_MB = '1';
    const { url, state } = await endless();
    await expect(convert(Channel, url)).rejects.toSatisfy(says('The answer of the audio converter is too large'));
    await vi.waitFor(() => expect(state.isOpen).toBe(false));
    expect(state.sent).toBeLessThan(20 * MB);
  });

  it.each(channels)('%s gives any other failure as it was', async (_name, Channel) => {
    const { url } = await start((_req, res) => void res.writeHead(422).end(JSON.stringify({ message: 'bad audio' })));
    const expected = Channel === EvolutionStartupService ? 'bad audio' : 'Request failed with status code 422';
    await expect(convert(Channel, url)).rejects.toSatisfy(says(expected));
  });

  // Also when private addresses are closed to what the users write: this one is of the server.
  it.each(channels)('%s takes an audio as large as the limit', async (_name, Channel) => {
    process.env.AUDIO_CONVERSION_MAX_MB = '1';
    vi.mocked(configService.get).mockImplementation((() => ({ ALLOW_PRIVATE_NETWORK: false })) as any);
    const audio = Buffer.alloc(MB, 1).toString('base64');
    const { url } = await start((req, res) => void req.resume().on('end', () => res.end(JSON.stringify({ audio }))));
    const converted = await convert(Channel, url);
    const base64 = Buffer.isBuffer(converted) ? converted.toString('base64') : converted.media;
    expect(base64 === audio).toBe(true);
  });
});

describe('media by its address', () => {
  it('goes where it always did when the instance has a proxy: only https images use it', async () => {
    const { url } = await start((_req, res) => void res.end('media'));
    const fake = service({ localProxy: { enabled: true, protocol: 'http', host: '127.0.0.1', port: '1' } });
    expect((await fake.downloadMediaBuffer(url, fake.imageAgents())).toString()).toBe('media');
    for await (const chunk of (await fake.downloadMediaStream(url)).stream) expect(chunk.toString()).toBe('media');
    await expect(fake.downloadMediaBuffer('https://127.0.0.1:2', fake.imageAgents())).rejects.toMatchObject({
      message: expect.stringContaining('127.0.0.1:1'),
    });
  });

  it('is not downloaded to learn its type', async () => {
    const { url, state } = await endless('application/pdf');
    expect(await service().mediaType(url)).toBe('application/pdf');
    await vi.waitFor(() => expect(state.isOpen).toBe(false));
    expect(state.sent).toBeLessThan(20 * MB);
  });

  it.each<[string, (url: string) => Promise<unknown>]>([
    ['image', (url) => service().prepareMediaMessage({ mediatype: 'image', media: url })],
    ['document', (url) => service().prepareMediaMessage({ mediatype: 'document', media: url, fileName: 'a.pdf' })],
    ['status', (url) => service().formatStatusMessage({ type: 'image', content: url, statusJidList: ['1'] })],
    ['sticker', (url) => service().convertToWebP(url)],
    ['profile picture', (url) => service().updateProfilePicture(url)],
  ])('is refused over the limit: %s', async (_name, run) => {
    process.env.MEDIA_MAX_MB = '1';
    const { url, state } = await endless('image/png');
    await expect(run(`${url}/a.png`)).rejects.toBeDefined();
    await vi.waitFor(() => expect(state.isOpen).toBe(false));
    expect(state.sent).toBeLessThan(20 * MB);
  });

  it('is not waited for when its server never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let asked = false;
      const { url } = await start(() => void (asked = true));
      const download = expect(service().downloadMediaBuffer(url)).rejects.toMatchObject({ code: 'ECONNABORTED' });
      while (!asked) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(121_000);
      await download;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the preview of a link', () => {
  const upload = async () => ({ mediaUrl: 'https://mmg.example.test/x', directPath: '/x' }) as any;

  const picture = () =>
    sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } })
      .png()
      .toBuffer();

  it('that goes with the text does not depend on the size of the page, and has its picture', async () => {
    const image = await picture();
    const { url } = await start((req, res) => {
      if (req.url === '/short') return void res.writeHead(302, { location: '/page' }).end();
      if (req.url === '/a.png') return void res.setHeader('content-type', 'image/png').end(image);
      res.setHeader('content-type', 'text/html; charset=latin1');
      const head = `<title>Año</title><meta property="og:image" content="${url}/a.png">`;
      res.end(Buffer.from(head + '<div>'.repeat(300_000), 'latin1'));
    });
    const started = Date.now();
    const info = await fetchUrlInfo(`${url}/short`, upload);
    expect(info).toMatchObject({ title: 'Año', 'matched-text': `${url}/short`, originalThumbnailUrl: `${url}/a.png` });
    expect(info.jpegThumbnail.length).toBeGreaterThan(100);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('keeps the text when its picture has no end', async () => {
    const image = await endless('image/png');
    const { url } = await start((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end(`<title>Page</title><meta property="og:image" content="${image.url}/a.png">`);
    });
    expect(await fetchUrlInfo(url, upload)).toMatchObject({ title: 'Page' });
    expect(image.state.sent).toBeLessThan(30 * MB);
  });

  it.each([
    ['its link to a picture', '<link rel="icon" href="/no.ico"><link rel="image_src" href="/a.png">'],
    ['its first picture', '<p>text</p><img alt="x > y" src="/a.png"><img src="/b.png">'],
    ['the one for previews before the others', '<img src="/b.png"><meta property="og:image" content="/a.png">'],
  ])('takes %s', async (_name, tags) => {
    const { url } = await start(async (req, res) => {
      if (req.url === '/a.png') return void res.end(await picture());
      res.setHeader('content-type', 'text/html').end(`<title>Page</title>${tags}`);
    });
    const info = await fetchUrlInfo(url, upload);
    expect(info.originalThumbnailUrl).toBe(`${url}/a.png`);
    expect(info.jpegThumbnail.length).toBeGreaterThan(100);
  });

  it.each(['<img src="http://">', '<meta property="og:image" content="http://">'])(
    'keeps the text with %s',
    async (tag) => {
      const { url } = await start((_req, res) => {
        res.setHeader('content-type', 'text/html').end(`<title>Page</title>${tag}`);
      });
      expect(await fetchUrlInfo(url, upload)).toMatchObject({ title: 'Page' });
      expect(await fetchLinkPreview(url)).toMatchObject({ title: 'Page' });
    },
  );

  it('takes a picture of 10 MB, and the log says when one is left out', async () => {
    const sizes: Record<string, number> = { '/10.png': 10, '/16.png': 16 };
    const { url } = await start(async (req, res) => {
      const size = sizes[req.url];
      if (size) return void res.end(Buffer.concat([await picture(), Buffer.alloc(size * MB)]));
      res.setHeader('content-type', 'text/html').end(`<title>Page</title><img src="${req.url.slice(1)}.png">`);
    });
    expect((await fetchUrlInfo(`${url}/10`, upload)).jpegThumbnail.length).toBeGreaterThan(100);
    const debug = vi.spyOn(Logger.prototype, 'debug');
    const left = await fetchUrlInfo(`${url}/16`, upload);
    expect(left.title).toBe('Page');
    expect(left.jpegThumbnail).toBeUndefined();
    expect(debug.mock.calls.join()).toContain('left out');
  });

  it('is the one that every text sends, unless the text has its own', () => {
    const fake = service();
    const [, , options] = fake.withUrlInfo(['1', { text: 'see https://example.test' }, { quoted: 1 }]);
    expect(options).toEqual({ getUrlInfo: expect.any(Function), quoted: 1 });
    expect(fake.withUrlInfo(['1', { text: 'no link' }])).toStrictEqual(['1', { text: 'no link' }]);
  });

  it.each<[string, (url: string) => Promise<unknown>]>([
    ['in a card', (url) => service().generateLinkPreview(url)],
    ['with the text', (url) => fetchUrlInfo(url, upload)],
  ])('stops reading a page without an end (%s)', async (_name, preview) => {
    const { url, state } = await endless('text/html');
    await preview(url).catch(() => undefined);
    await vi.waitFor(() => expect(state.isOpen).toBe(false));
    expect(state.sent).toBeLessThan(20 * MB);
  });

  it('is asked through the proxy of the instance, also when the page has moved', async () => {
    const through: string[] = [];
    const page = await start((req, res) => {
      if (req.url === '/old') res.writeHead(301, { location: '/new/' }).end();
      else
        res.setHeader('content-type', 'text/html').end('<title>Page</title><meta property="og:image" content="a.png">');
    });
    const proxy = await start((_req, res) => res.writeHead(500).end());
    proxy.server.on('connect', (req, client) => {
      through.push(req.url);
      const [host, port] = req.url.split(':');
      const target = connect(Number(port), host, () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n');
        client.pipe(target).pipe(client);
      });
      target.on('error', () => client.destroy());
      client.on('error', () => target.destroy());
    });
    const { hostname, port } = new URL(proxy.url);
    const fake = service({ localProxy: { enabled: true, protocol: 'http', host: hostname, port } });

    expect(await fake.generateLinkPreview(page.url)).toMatchObject({ externalAdReply: { title: 'Page' } });
    expect(await fetchUrlInfo(page.url, upload, fake.proxyAgents())).toMatchObject({ title: 'Page' });
    for (const agents of [undefined, fake.proxyAgents()]) {
      expect(await fetchUrlInfo(`${page.url}/old`, upload, agents)).toMatchObject({
        title: 'Page',
        originalThumbnailUrl: `${page.url}/new/a.png`,
      });
    }
    // The two pages, then the one that has moved with its new address, and the pictures.
    expect(through).toEqual(Array(6).fill(new URL(page.url).host));

    // Without private addresses, none of the steps can lead to one.
    vi.mocked(configService.get).mockImplementation(((key: any) =>
      key === 'OUTBOUND' ? { ALLOW_PRIVATE_NETWORK: false } : {}) as any);
    await expect(fetchUrlInfo(`${page.url}/old`, upload, fake.proxyAgents())).rejects.toBeDefined();
    expect(through).toHaveLength(6);
  });

  it('reads the end of an address at once', async () => {
    const started = Date.now();
    await service().generateLinkPreview(`http://127.0.0.1:1/${'.'.repeat(300_000)}x`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('the errors webhook', () => {
  it('tells the error, the date and the server, and nothing else: its receiver gets no key', async () => {
    // Without a value, a key in the notice is lost when it is sent, and nobody notices it.
    vi.stubEnv('AUTHENTICATION_API_KEY', 'the-global-key');
    let body = '';
    const { url } = await start(async (req, res) => {
      for await (const part of req) body += part;
      res.end();
    });
    const error = Object.assign(new Error(), { status: 404, error: 'Not Found', message: ['no such instance'] });
    await sendToErrorsWebhook(url, errorNotice(error as any, 'https://api.example.test'));

    expect(body).not.toContain('the-global-key');
    const { date_time, ...notice } = JSON.parse(body);
    expect(Math.abs(Date.now() - Date.parse(date_time))).toBeLessThan(60_000);
    expect(notice).toEqual({
      event: 'error',
      data: {
        error: 'Not Found',
        message: ['no such instance'],
        status: 404,
        response: { message: ['no such instance'] },
      },
      server_url: 'https://api.example.test',
    });
  });

  it('does not fail, nor write the notice in the log, when its server does not take it', async () => {
    const { url } = await start((_req, res) => void res.writeHead(500).end());
    await expect(sendToErrorsWebhook(url, { api_key: 'the-global-key' })).resolves.toBeUndefined();
    await expect(sendToErrorsWebhook('http://127.0.0.1:1', { api_key: 'the-global-key' })).resolves.toBeUndefined();
    expect(logged).toContain('did not take a notice: 500');
    expect(logged).not.toContain('the-global-key');
  });

  it('does not pile up notices, nor read an answer without an end', async () => {
    let asked = 0;
    const { url } = await start(() => void (asked += 1));
    for (let i = 0; i < 300; i++) void sendToErrorsWebhook(url, {});
    await vi.waitFor(() => expect(asked).toBe(100));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toBe(100);
  });
});
