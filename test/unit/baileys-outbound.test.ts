// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { type AddressInfo, createServer, type Socket } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { configService } from '@config/env.config';
import { prepareWAMessageMedia } from 'baileys';

let cleanups: Array<() => unknown> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function startListener() {
  let connections = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/pdf\r\nContent-Length: 6\r\n\r\nsecret');
  });
  server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, 'listening');
  return { port: (server.address() as AddressInfo).port, connections: () => connections };
}

function allowPrivateNetwork() {
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation((key) =>
    key === 'OUTBOUND' ? { ALLOW_PRIVATE_NETWORK: true } : get(key),
  );
}

async function startMediaServer(size = 4096) {
  let delivered = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.write(`HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: image/png\r\nContent-Length: ${size}\r\n\r\n`);
    socket.end(Buffer.alloc(size, 1), () => (delivered += 1));
  });
  server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/media`, delivered: () => delivered };
}

const jid = (n: number) => ['5511', String(900000000 + n)].join('') + '@s.whatsapp.net';

function fakeService() {
  const service = Object.create(BaileysStartupService.prototype);
  Object.assign(service, {
    instance: { name: 'outbound-test' },
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    localSettings: {},
    client: { waUploadToServer: vi.fn(async () => ({ mediaUrl: 'https://mmg.whatsapp.net/x', directPath: '/x' })) },
    baileysCache: { get: vi.fn(), set: vi.fn() },
  });
  return service;
}

describe('Baileys media downloads', () => {
  it('does not let Baileys download a document from an internal address', async () => {
    const listener = await startListener();
    const service = fakeService();

    await expect(
      service.prepareMediaMessage({
        mediatype: 'document',
        media: `http://127.0.0.1:${listener.port}/latest/meta-data/`,
        fileName: 'meta.pdf',
      }),
    ).rejects.toThrow();
    expect(listener.connections()).toBe(0);
  });

  it('does not download a status image from an internal address', async () => {
    const listener = await startListener();
    const service = fakeService();

    await expect(
      service.formatStatusMessage({
        type: 'image',
        content: `http://localhost:${listener.port}/x.png`,
        statusJidList: [['5511', '900000001'].join('') + '@s.whatsapp.net'],
      }),
    ).rejects.toThrow(/private or internal/);
    expect(listener.connections()).toBe(0);
  });
});

describe('media downloaded before sending', () => {
  it('sends the same status media to every batch of recipients', async () => {
    allowPrivateNetwork();
    const media = await startMediaServer();
    const service = fakeService();
    const upload = async () => ({ mediaUrl: 'https://mmg.whatsapp.net/x', directPath: '/x' });
    const sentLengths: number[] = [];
    service.client.sendMessage = vi.fn(async (_jid: string, content: any) => {
      const prepared: any = await prepareWAMessageMedia({ image: content.image } as any, { upload } as any);
      sentLengths.push(Number(prepared.imageMessage.fileLength));
      return { key: { id: 'status-id' } };
    });

    const status = await service.formatStatusMessage({
      type: 'image',
      content: media.url,
      statusJidList: Array.from({ length: 25 }, (_, i) => jid(i)),
    });
    await service.sendMessage('status@broadcast', { status });

    expect(sentLengths).toEqual([4096, 4096, 4096]);
  });

  it('finishes the download even when the send fails', async () => {
    allowPrivateNetwork();
    const media = await startMediaServer(8 * 1024 * 1024);
    const service = fakeService();
    service.sendMessageWithTyping = vi.fn(async () => {
      throw new Error('number does not exist');
    });

    await expect(service.audioWhatsapp({ number: jid(1), audio: media.url, encoding: false })).rejects.toThrow(
      'number does not exist',
    );
    await vi.waitFor(() => expect(media.delivered()).toBe(1), { timeout: 2000 });
  });
});

describe('link preview', () => {
  const page = (head: string, body = '') => `<html><head>${head}</head><body>${body}</body></html>`;

  async function startSite(html: string) {
    let requests = 0;
    const server = createHttpServer((_req, res) => {
      requests += 1;
      res.setHeader('content-type', 'text/html');
      res.end(html);
    });
    server.listen(0, '127.0.0.1');
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    await once(server, 'listening');
    return { port: (server.address() as AddressInfo).port, requests: () => requests };
  }

  it('never reaches a host of the internal network', async () => {
    const site = await startSite(page('<title>internal</title>'));
    const service = fakeService();

    for (const host of ['127.0.0.1', 'localhost', '[::ffff:127.0.0.1]']) {
      expect(await service.generateLinkPreview(`see http://${host}:${site.port}/page`), host).toBeUndefined();
    }
    expect(site.requests()).toBe(0);
  });

  it('shows the title, the description and the picture of the page', async () => {
    allowPrivateNetwork();
    const site = await startSite(
      page(`<title>Plain</title>
        <meta property="og:title" content="A > B">
        <meta property="og:description" content='What it is'>
        <meta property="og:image" content="/cover.png">`),
    );
    const url = `http://127.0.0.1:${site.port}/page`;

    const preview = await fakeService().generateLinkPreview(`see ${url}.`);

    expect(preview.externalAdReply).toMatchObject({
      title: 'A > B',
      body: 'What it is',
      thumbnailUrl: `http://127.0.0.1:${site.port}/cover.png`,
      sourceUrl: url,
    });
  });

  const manyAttributes = `<meta ${Array.from({ length: 150_000 }, (_, i) => `a${i}`).join(' ')}>`;

  it.each([
    ['deep', '', '<div>'.repeat(600_000)],
    ['full of attributes', manyAttributes, ''],
  ])('answers at once for a page that is %s', async (_case, head, body) => {
    allowPrivateNetwork();
    const site = await startSite(page(`<title>Deep</title>${head}`, body));
    const started = Date.now();

    const preview = await fakeService().generateLinkPreview(`http://127.0.0.1:${site.port}/`);

    expect(preview.externalAdReply.title).toBe('Deep');
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
