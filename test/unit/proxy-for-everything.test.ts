import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { type AddressInfo, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import { generateWAMessageContent, getMediaKeys, getWAUploadToServer, initAuthCreds } from 'baileys';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The settings of the environment, read when the configuration is loaded.
vi.hoisted(() => {
  process.env.DATABASE_SAVE_DATA_INSTANCE = 'true';
  process.env.DATABASE_SAVE_IS_ON_WHATSAPP = 'false';
  process.env.OUTBOUND_ALLOW_PRIVATE_NETWORK = 'true';
});

const refs = vi.hoisted(() => ({ configs: [] as any[] }));
vi.mock('baileys', async (original) => {
  const actual: any = await original();
  return { ...actual, default: (config: any) => (refs.configs.push(config), actual.default(config)) };
});
vi.mock('@api/server.module', () => ({
  waMonitor: {},
  chatbotController: { emit: vi.fn() },
  eventManager: { emit: vi.fn() },
}));
vi.mock('@utils/use-multi-file-auth-state-prisma', () => ({
  default: vi.fn(async () => ({
    state: {
      creds: { ...initAuthCreds(), me: { id: '15550100001:1@s.whatsapp.net' }, account: {} },
      keys: { get: async () => ({}), set: async () => undefined },
    },
    saveCreds: async () => undefined,
    removeCreds: async () => undefined,
  })),
}));

import {
  downloadMessageMedia,
  mediaLimits,
  MediaRefusedError,
} from '@api/integrations/channel/whatsapp/helpers/incomingMedia.helper';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { EvoaiService } from '@api/integrations/chatbot/evoai/services/evoai.service';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { ConfigService } from '@config/env.config';

import { anonymousHttps, recordingProxy, withoutInternet } from '../support/recording-proxy';

const WEB = 'web.whatsapp.com:443';
const MEDIA = 'mmg.whatsapp.net:443';
/** The page is not JSON. */
const VERSION = 'self.__swData={"client_revision":1012345678}';
const FILE = Buffer.from('the file that somebody sent');

let net: ReturnType<typeof withoutInternet>;
let cleanups: Array<() => unknown>;

beforeEach(() => {
  net = withoutInternet();
  cleanups = [() => net.restore()];
  refs.configs.length = 0;
});
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  vi.restoreAllMocks();
});

/** What has to happen is waited for well beyond what the slowest machine takes. */
const until = (check: () => unknown) => vi.waitFor(check, 10_000);

/**
 * The second attempt to download a file waits five seconds. The fifteen that a proxy has to start to give it only end
 * before for a `silent` one, and once it was asked: by the clock, a slow machine would not let the good ones answer.
 */
function withoutPauses(silent?: Awaited<ReturnType<typeof silence>>) {
  const wait = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: any, ms: number, ...args: any[]) => {
    if (ms !== 15_000 || !silent) return wait(run, ms === 5000 ? 0 : ms, ...args);
    // In Node, `clearTimeout` ends an interval too.
    const timer = setInterval(() => {
      if (!silent.isAsked()) return;
      clearInterval(timer);
      run(...args);
    }, 10);
    return timer;
  }) as any);
}

/** Where a tunnel ends that opens and says nothing, not even to start TLS. */
async function silence() {
  const open = new Set<any>();
  const server = createTcpServer((socket) => void open.add(socket.on('error', () => undefined)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => (open.forEach((socket) => socket.destroy()), server.close()));
  return { port: (server.address() as AddressInfo).port, isAsked: () => open.size > 0 };
}

async function https(...args: Parameters<typeof anonymousHttps>) {
  const server = await anonymousHttps(...args);
  cleanups.push(server.close);
  return server;
}

async function proxyOf(protocol: 'http' | 'socks5', answers = {}) {
  const proxy = await recordingProxy(protocol, answers);
  cleanups.push(() => proxy.close());
  return proxy;
}

/** The settings of the server with the address of a list that has only this proxy. */
async function listOf({ settings }: { settings: { host: string; port: string } }) {
  const list = createServer((_req, res) => res.end(`${settings.host}:${settings.port}`));
  await new Promise<void>((resolve) => list.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => list.close());
  return { HOST: `http://127.0.0.1:${(list.address() as AddressInfo).port}/proxyscrape` };
}

function memoryCache() {
  const store = new Map<string, any>();
  return {
    store,
    get: async (key: string) => store.get(key),
    set: async (key: string, value: unknown) => void store.set(key, value),
    hGet: async (key: string, field: string) => store.get(`${key}:${field}`),
    hSet: async (key: string, field: string, value: unknown) => void store.set(`${key}:${field}`, value),
    delete: async (key: string) => void store.delete(key),
  };
}

/** An account of WhatsApp Web with the proxy that `row` has stored, and `PROXY_HOST` as `server`. */
function account(row: any, server: any = {}) {
  const stored = { proxy: row, read: async () => stored.proxy };
  const empty = new Proxy({}, { get: () => async () => null as any });
  const proxy = {
    findUnique: () => stored.read(),
    upsert: async ({ update }: any) => void (stored.proxy = update),
  };
  const prisma: any = new Proxy({}, { get: (_, model) => (model === 'proxy' ? proxy : empty) });
  const config = new ConfigService();
  const env = config.get<any>('PROXY');
  vi.spyOn(config, 'get').mockImplementation(((key: string) =>
    key === 'PROXY' ? { ...env, ...server } : ConfigService.prototype.get.call(config, key)) as any);
  const cache = memoryCache();
  const service: any = new BaileysStartupService(
    config,
    { emit: () => true } as any,
    prisma,
    cache as any,
    cache as any,
    cache as any,
    {} as any,
  );
  service.setInstance({ instanceName: 'proxied', instanceId: 'proxied-id', integration: 'WHATSAPP-BAILEYS' });
  const lines: string[] = [];
  for (const level of ['info', 'warn', 'error', 'verbose', 'log']) {
    service.logger[level] = (line: any) => void lines.push(line instanceof Error ? String(line) : JSON.stringify(line));
  }
  // No connection leaves this machine, so all of them end. The next one is started by the test: three seconds later, it
  // would take the place of the client that a slow test is still using.
  const schedule = service.scheduleReconnect;
  service.scheduleReconnect = (_ms: number, ...rest: any[]) => schedule.call(service, 2 ** 31 - 1, ...rest);
  cleanups.push(() => service.stop());
  return { service, stored, cache, lines };
}

/** The encrypted file as the media servers have it, and the message that announces it. */
async function sentFile(kind: 'document' | 'image' = 'document') {
  const mediaKey = randomBytes(32);
  const { cipherKey, iv, macKey } = await getMediaKeys(mediaKey, kind);
  const aes = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([aes.update(FILE), aes.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  const content = { url: 'https://mmg.whatsapp.net/f', directPath: '/f', mediaKey, mimetype: 'text/plain' };
  return {
    body: Buffer.concat([encrypted, mac]),
    message: () => ({ key: { id: 'FILE', remoteJid: '15550100002@s.whatsapp.net' }, message: { [`${kind}Message`]: content } }),
  };
}

async function upload(config: any) {
  const folder = await mkdtemp(join(tmpdir(), 'proxy-upload-'));
  cleanups.push(() => rm(folder, { recursive: true }));
  await writeFile(join(folder, 'file'), FILE);
  const hosts = [{ hostname: 'mmg.whatsapp.net', maxContentLengthBytes: 0 }];
  const send = getWAUploadToServer({ customUploadHosts: [], options: {}, ...config }, async () => ({ auth: 'a', ttl: 1, hosts, fetchDate: new Date() }));
  const fileEncSha256B64 = createHash('sha256').update(FILE).digest('base64');
  return send(join(folder, 'file'), { mediaType: 'document', fileEncSha256B64 });
}

describe('the proxy that is used', () => {
  const disabled = { enabled: false, host: '', port: '', protocol: '', username: '', password: '' };
  const inUse = (service: any) => service.proxyAgents()?.httpsAgent.proxy.host;
  const server = { HOST: '192.0.2.1', PORT: '3128', PROTOCOL: 'http' };
  const own = { enabled: true, host: '192.0.2.2', port: '3128', protocol: 'http', username: '', password: '' };

  it('is the one of the server as soon as the one of the instance is removed, also to connect again', async () => {
    const { service } = account(own, server);
    await service.connectToWhatsapp();
    expect(inUse(service)).toBe('192.0.2.2:3128');

    await service.setProxy(disabled);
    expect(inUse(service)).toBe('192.0.2.1:3128');

    refs.configs.length = 0;
    await service.reloadConnection();
    expect(refs.configs[0].agent.proxy.host).toBe('192.0.2.1:3128');
  });

  it('is read again when a setting connects again', async () => {
    const { service, stored } = account(null);
    await service.connectToWhatsapp();
    stored.proxy = own;
    refs.configs.length = 0;
    await service.reloadConnection();
    expect(refs.configs[0].agent.proxy.host).toBe('192.0.2.2:3128');
  });

  it('is none when nobody has one', async () => {
    const { service } = account(own);
    await service.connectToWhatsapp();
    await service.setProxy(disabled);
    expect(service.proxyAgents()).toBeUndefined();
  });

  it('is the same while the settings are read, and when they cannot be', async () => {
    const { service, stored } = account(own);
    await service.connectToWhatsapp();
    let fail: (error: Error) => void;
    stored.read = () => new Promise((_, reject) => (fail = reject));
    refs.configs.length = 0;

    const reading = service.reloadConnection();
    expect(inUse(service)).toBe('192.0.2.2:3128');
    fail(new Error('Connection terminated'));
    await expect(reading).rejects.toBeDefined();
    expect(inUse(service)).toBe('192.0.2.2:3128');
    expect(refs.configs).toEqual([]);
  });

  it('is the one that was saved while the settings were read, also for the version', async () => {
    const proxy = await proxyOf('http');
    const { service, stored } = account(null);
    let answer: (row: any) => void;
    stored.read = () => new Promise((resolve) => (answer = resolve));
    const connecting = service.connectToWhatsapp();
    await until(() => expect(answer).toBeDefined());

    await service.setProxy(proxy.settings);
    // What was read is from before.
    answer(null);
    await connecting;
    expect(inUse(service)).toBe(`${proxy.settings.host}:${proxy.settings.port}`);
    expect(proxy.asked[0]).toBe(WEB);
    expect(net.direct).toEqual([]);
  });

  it('is the one that was saved while the version was asked for', async () => {
    const { service } = account(own);
    const { get } = service.cache;
    service.cache.get = async (key: string) => {
      await service.setProxy({ ...own, host: '192.0.2.3' });
      return get(key);
    };
    await service.connectToWhatsapp();
    expect(refs.configs[0].agent.proxy.host).toBe('192.0.2.3:3128');
    expect(refs.configs[0].fetchAgent.proxy.host).toBe('192.0.2.3:3128');
  });

  it('is one of the list of the server when the one of the instance is removed', async () => {
    const proxy = await proxyOf('http');
    const list = await listOf(proxy);
    const { service } = account(own, list);
    await service.connectToWhatsapp();
    await service.setProxy(disabled);
    expect(inUse(service)).toBe(`${proxy.settings.host}:${proxy.settings.port}`);

    // The list was down at that moment.
    service.listedProxy = undefined;
    expect((await service.mediaAgent()).proxy.host).toBe(`${proxy.settings.host}:${proxy.settings.port}`);
  });

  it('does not connect again an account that was closed while it was read', async () => {
    const { service, stored } = account(own);
    await service.connectToWhatsapp();
    let answer: (row: any) => void;
    stored.read = () => new Promise((resolve) => (answer = resolve));
    refs.configs.length = 0;

    const reading = service.reloadConnection();
    service.stops++;
    answer(own);
    await expect(reading).rejects.toBeDefined();
    expect(refs.configs).toEqual([]);
  });
});

describe.each(['http', 'socks5'] as const)('through a proxy over %s', (protocol) => {
  it('goes the version of WhatsApp Web, and the connection', async () => {
    const web = await https(() => ({ body: VERSION }));
    const proxy = await proxyOf(protocol, { 'web.whatsapp.com': web.port });

    await account(proxy.settings).service.connectToWhatsapp();

    await until(() => expect(proxy.asked.length).toBeGreaterThanOrEqual(2));
    expect(web.asked[0]).toBe('/sw.js');
    expect(new Set(proxy.asked)).toEqual(new Set([WEB]));
    expect(refs.configs[0].version).toEqual([2, 3000, 1012345678]);
    expect(net.direct).toEqual([]);
  });

  it('goes the second source of the version too, and the account connects without any', async () => {
    const proxy = await proxyOf(protocol);
    await account(proxy.settings).service.connectToWhatsapp();
    expect(proxy.asked.slice(0, 2)).toEqual([WEB, 'raw.githubusercontent.com:443']);
    expect(refs.configs).toHaveLength(1);
    expect(net.direct).toEqual([]);
  });

  it('goes a file that is uploaded', async () => {
    const media = await https(() => ({ body: '{"url":"https://mmg.whatsapp.net/u","direct_path":"/u"}' }));
    const proxy = await proxyOf(protocol, { 'mmg.whatsapp.net': media.port });
    await account(proxy.settings).service.connectToWhatsapp();

    expect(await upload(refs.configs[0])).toMatchObject({ directPath: '/u' });
    expect(proxy.asked).toContain(MEDIA);
    expect(net.direct).toEqual([]);
  });
});

it('through a proxy of a list go the version and the connection', async () => {
  const web = await https(() => ({ body: VERSION }));
  const proxy = await proxyOf('http', { 'web.whatsapp.com': web.port });
  await account(null, await listOf(proxy)).service.connectToWhatsapp();
  await until(() => expect(proxy.asked.length).toBeGreaterThanOrEqual(2));
  expect(web.asked[0]).toBe('/sw.js');
  expect(refs.configs[0].version).toEqual([2, 3000, 1012345678]);
  expect(net.direct).toEqual([]);
});

it('without a proxy, everything goes directly, as before', async () => {
  const { service } = account(null);
  await service.connectToWhatsapp();
  await until(() => expect(net.direct.filter((host) => host === WEB)).toHaveLength(2));
  expect(net.direct).toContain('raw.githubusercontent.com:443');
  expect(refs.configs[0]).not.toHaveProperty('agent');
  expect(refs.configs[0]).not.toHaveProperty('fetchAgent');
  expect(refs.configs[0]).not.toHaveProperty('options');
});

it('the password of a proxy that fails is neither in the log nor in the shared cache', async () => {
  const proxy = await proxyOf('http');
  const { service, cache, lines } = account({ ...proxy.settings, username: 'user-hidden', password: 'pass-hidden' });
  await service.connectToWhatsapp();
  const failure = lines.find((line) => line.includes('WaWeb version error'));
  expect(failure).toContain('502');
  expect(lines.join() + JSON.stringify([...cache.store])).not.toContain('hidden');
});

describe.each(['http', 'socks5', 'a list'] as const)('through a proxy of %s', (kind) => {
  it('come the files, also in the second attempt and when the phone sends them again', async () => {
    const file = await sentFile();
    const failures: number[] = [];
    const media = await https(() => {
      const status = failures.shift();
      return status ? { status } : { body: file.body };
    });
    const proxy = await proxyOf(kind === 'a list' ? 'http' : kind, { 'mmg.whatsapp.net': media.port });
    const { service } = kind === 'a list' ? account(null, await listOf(proxy)) : account(proxy.settings);
    await service.connectToWhatsapp();
    service.client.updateMediaMessage = vi.fn(async () => file.message());
    withoutPauses();

    const read = async () => (await service.getBase64FromMediaMessage({ message: file.message() }, true)).buffer;
    expect(await read()).toEqual(FILE);
    failures.push(500);
    expect(await read()).toEqual(FILE);
    expect(service.client.updateMediaMessage).not.toHaveBeenCalled();
    failures.push(404);
    expect(await read()).toEqual(FILE);
    expect(service.client.updateMediaMessage).toHaveBeenCalledOnce();

    expect(proxy.asked.filter((asked) => asked === MEDIA)).toHaveLength(5);
    expect(net.direct).toEqual([]);
  });
});

it('a proxy that does not let the files through makes them fail with its reason, and the account goes on', async () => {
  const proxy = await proxyOf('http');
  const { service, lines } = account(proxy.settings);
  await service.connectToWhatsapp();
  const { client } = service;
  withoutPauses();
  const { message } = await sentFile();
  await expect(service.getBase64FromMediaMessage({ message: message() })).rejects.toMatchObject({ status: 400 });
  expect(lines.join()).toContain('HTTP 502 through the proxy');
  expect(service.client).toBe(client);
  expect(net.direct).toEqual([]);
});

it('a proxy that says nothing does not hold a file for ever', async () => {
  const media = await https(() => undefined);
  const proxy = await proxyOf('http', { 'mmg.whatsapp.net': media.port });
  const { service } = account(proxy.settings);
  await service.connectToWhatsapp();
  const { message } = await sentFile();
  const limits = { ...mediaLimits(), totalMs: 200 };
  const download = downloadMessageMedia(message() as any, vi.fn(), limits, await service.mediaAgent());
  await expect(download).rejects.toBeInstanceOf(MediaRefusedError);
});

it('a photo that a silent proxy does not give does not hold the text that comes behind', async () => {
  const silent = await silence();
  const proxy = await proxyOf('http', { 'mmg.whatsapp.net': silent.port });
  const { service, lines } = account(proxy.settings);
  await service.connectToWhatsapp();
  withoutPauses(silent);
  service.localWebhook = { enabled: true, webhookBase64: true };
  const told: string[] = [];
  service.sendDataWebhook = (event: string, data: any) => void (event === 'messages.upsert' && told.push(data.key.id));
  const { message } = await sentFile('image');
  const received = (id: string, content: any) =>
    service.client.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{ ...message(), message: content, key: { ...message().key, id, fromMe: false }, messageTimestamp: 1 }],
    });

  received('PHOTO', message().message);
  received('TEXT', { conversation: 'hello' });
  await until(() => expect(told).toEqual(['PHOTO', 'TEXT']));
  expect(lines.join()).toContain('did not arrive in time');
  expect(proxy.asked.filter((asked) => asked === MEDIA)).toHaveLength(1);
});

it('a silent proxy is not waited for a second time', async () => {
  const silent = await silence();
  const proxy = await proxyOf('http', { 'mmg.whatsapp.net': silent.port });
  const { service } = account(proxy.settings);
  await service.connectToWhatsapp();
  withoutPauses(silent);
  const { message } = await sentFile();
  await expect(service.getBase64FromMediaMessage({ message: message() })).rejects.toMatchObject({ status: 400 });
  expect(proxy.asked.filter((asked) => asked === MEDIA)).toHaveLength(1);
});

describe('an account that is loaded and has not connected', () => {
  it.each(['its own proxy', 'the proxy of the server'])('downloads through %s', async (whose) => {
    const file = await sentFile();
    const media = await https(() => ({ body: file.body }));
    const proxy = await proxyOf('http', { 'mmg.whatsapp.net': media.port });
    const { host, port, protocol } = proxy.settings;
    const { service } =
      whose === 'its own proxy' ? account(proxy.settings) : account(null, { HOST: host, PORT: port, PROTOCOL: protocol });
    withoutPauses();
    expect((await service.getBase64FromMediaMessage({ message: file.message() }, true)).buffer).toEqual(FILE);
    expect(proxy.asked).toEqual([MEDIA]);
    expect(net.direct).toEqual([]);
  });

  it('downloads nothing if its proxy cannot be read', async () => {
    const { service, stored } = account(null);
    stored.read = async () => Promise.reject(new Error('Connection terminated'));
    withoutPauses();
    const { message } = await sentFile();
    await expect(service.getBase64FromMediaMessage({ message: message() })).rejects.toMatchObject({ status: 400 });
    expect(net.direct).toEqual([]);
  });
});

it('the address of a file that fails is neither in the answer nor in the log', async () => {
  const proxy = await proxyOf('http');
  const { service, lines } = account(proxy.settings);
  await service.connectToWhatsapp();
  withoutPauses();
  service.logger.error = (line: any) => void lines.push(line instanceof Error ? String(line.stack) : JSON.stringify(line));
  const { message } = await sentFile();
  const error = await service.getBase64FromMediaMessage({ message: message() }).catch((failure: any) => failure);
  for (const text of [JSON.stringify(error), lines.join()]) {
    expect(text).toContain('HTTP 502 through the proxy: Failed to fetch stream from https://mmg.whatsapp.net');
    expect(text).not.toContain('whatsapp.net/');
  }
});

it('a proxy does not take a file from a server that is not of WhatsApp', async () => {
  const proxy = await proxyOf('http');
  const { service } = account(proxy.settings);
  await service.connectToWhatsapp();
  const documentMessage = { url: 'https://192.0.2.1/f', mediaKey: randomBytes(32), mimetype: 'text/plain' };
  const file: any = { key: { id: 'F' }, message: { documentMessage } };
  await expect(downloadMessageMedia(file, vi.fn(), undefined, await service.mediaAgent())).rejects.toThrow('media host');
  expect(proxy.asked).not.toContain('192.0.2.1:443');
});

it('without a proxy the files come directly, as before', async () => {
  const { service } = account(null);
  await service.connectToWhatsapp();
  withoutPauses();
  const { message } = await sentFile();
  await expect(service.getBase64FromMediaMessage({ message: message() })).rejects.toMatchObject({ status: 400 });
  expect(net.direct.filter((host) => host === MEDIA)).toHaveLength(2);
});

describe('the bots', () => {
  it.each(['OpenAI', 'EvoAI'])('of %s download through the proxy of the instance', async (bot) => {
    const file = await sentFile('image');
    const media = await https(() => ({ body: file.body }));
    const proxy = await proxyOf('http', { 'mmg.whatsapp.net': media.port });
    const { service } = account(proxy.settings);
    await service.connectToWhatsapp();
    const sent = vi.spyOn(axios, 'post').mockResolvedValue({ data: { text: 'heard' } });

    if (bot === 'OpenAI') {
      const openai: any = Object.assign(Object.create(OpenaiService.prototype), {
        logger: { error: vi.fn() },
        configService: { get: () => 'en' },
        prismaRepository: {
          openaiSetting: { findFirst: async () => ({ openaiCredsId: 'c', speechToText: true }) },
          openaiCreds: { findFirst: async () => ({ apiKey: 'k' }) },
        },
      });
      expect(await openai.speechToText(file.message(), service)).toBe('heard');
    } else {
      const evoai: any = Object.assign(Object.create(EvoaiService.prototype), {
        logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
        configService: { get: () => ({ URL: 'http://localhost' }) },
        withTranscriptions: async (text: string) => ({ text }),
        imageOf: () => file.message(),
        textWithImage: (text: string) => text,
        tokenForBot: () => undefined,
        whileTyping: (_instance: any, _jid: string, ask: () => Promise<any>) => ask(),
      });
      const settings = { agentUrl: 'http://bot.example.com', apiKey: 'k' };
      await evoai.sendMessageToBot(service, { sessionId: 's' }, {}, settings, 'jid', 'Ana', 'look', {});
      expect((sent.mock.calls[0][1] as any).params.message.parts[1].file.bytes).toBe(FILE.toString('base64'));
    }
    expect(proxy.asked).toContain(MEDIA);
    expect(net.direct).toEqual([]);
  });
});

it.each(['http', 'socks5'] as const)('a photo whose text is edited is read through a proxy over %s', async (protocol) => {
  const proxy = await proxyOf(protocol);
  const { service } = account(proxy.settings);
  await service.connectToWhatsapp();

  const edit = { id: 'PHOTO', remoteJid: '15550100002@s.whatsapp.net', fromMe: true };
  const content = { image: { url: 'https://mmg.whatsapp.net/f' }, caption: 'better', edit };
  await expect(service.client.sendMessage(edit.remoteJid, content)).rejects.toThrow();
  expect(proxy.asked).toContain(MEDIA);
  expect(net.direct).toEqual([]);
});

describe.each(['15550100002@s.whatsapp.net', '120363000000000001@newsletter'])('the text of a photo in %s', (jid) => {
  const editing = async (answers: Record<string, number>, silent?: Awaited<ReturnType<typeof silence>>) => {
    const proxy = await proxyOf('http', answers);
    const { service } = account(proxy.settings);
    await service.connectToWhatsapp();
    const key = { id: 'PHOTO', remoteJid: jid, fromMe: true };
    service.assertEditable = async () => undefined;
    const imageMessage = { url: 'https://mmg.whatsapp.net/f' };
    service.getMessage = async () => ({ key, messageType: 'imageMessage', message: { imageMessage } });
    const send = vi.fn(async () => undefined);
    service.client.sendMessage = send;
    withoutPauses(silent);
    return { proxy, send, edited: service.updateMessage({ number: jid, text: 'better', key }) };
  };

  it('is edited with the file that came through the proxy', async () => {
    const media = await https(() => ({ body: FILE }));
    const { proxy, send, edited } = await editing({ 'mmg.whatsapp.net': media.port });
    await edited;
    expect(send).toHaveBeenCalledWith(jid, expect.objectContaining({ image: FILE, caption: 'better' }));
    expect(proxy.asked).toContain(MEDIA);
    expect(net.direct).toEqual([]);
  });

  it('fails in time when the proxy says nothing, and nothing is sent', async () => {
    const silent = await silence();
    const { send, edited } = await editing({ 'mmg.whatsapp.net': silent.port }, silent);
    await expect(edited).rejects.toMatchObject({ status: 400 });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('the photo that is uploaded when its text is edited', () => {
  const key = { id: 'PHOTO', remoteJid: '15550100002@s.whatsapp.net', fromMe: true };
  /** The real Baileys makes the message, up to what it uploads. */
  const editing = async (answer: () => { status?: number; body?: Buffer }) => {
    const media = await https(answer);
    const proxy = await proxyOf('http', { 'mmg.whatsapp.net': media.port });
    const { service } = account(proxy.settings);
    await service.connectToWhatsapp();
    const uploaded: Buffer[] = [];
    const upload = async (path: string) => {
      uploaded.push(await readFile(path));
      return { mediaUrl: 'https://mmg.whatsapp.net/new', directPath: '/new' };
    };
    const made: any[] = [];
    service.client.sendMessage = async (jid: string, content: any) =>
      void made.push(await generateWAMessageContent(content, { ...refs.configs[0], jid, upload } as any));
    service.assertEditable = async () => undefined;
    withoutPauses();
    const edit = (message: any) => {
      service.getMessage = async () => JSON.parse(JSON.stringify({ key, messageType: 'imageMessage', message }));
      return service.updateMessage({ number: key.remoteJid, text: 'better', key });
    };
    return { edit, uploaded, made };
  };
  /** As the database gives it: the bytes of the key, by their index. */
  const kept = ({ imageMessage }: any) => ({ imageMessage: { ...imageMessage, mediaKey: { ...imageMessage.mediaKey } } });

  it('is the one that was sent, not its encrypted copy', async () => {
    const file = await sentFile('image');
    const { edit, uploaded, made } = await editing(() => ({ body: file.body }));
    await edit(kept(file.message().message));

    const { mediaKey, caption } = made[0].protocolMessage.editedMessage.imageMessage;
    expect(caption).toBe('better');
    const { cipherKey, iv } = await getMediaKeys(mediaKey, 'image');
    const aes = createDecipheriv('aes-256-cbc', cipherKey, iv);
    expect(uploaded).toHaveLength(1);
    expect(Buffer.concat([aes.update(uploaded[0].subarray(0, -10)), aes.final()])).toEqual(FILE);
  });

  it.each([
    ['is refused', { status: 403 }, 'HTTP 403'],
    ['is not the one of the message', { body: Buffer.alloc(74) }, 'MAC'],
  ])('is not sent when its file %s, and the answer says why', async (_, answer, reason) => {
    const { edit, uploaded, made } = await editing(() => answer);
    const error = await edit(kept((await sentFile('image')).message().message)).catch((failure: any) => failure);
    expect(error).toMatchObject({ status: 400 });
    expect(JSON.stringify(error)).toContain(reason);
    expect([uploaded, made]).toEqual([[], []]);
  });
});

it('a call writes no whole phone in the log', async () => {
  const { service, lines } = account(null);
  await service.connectToWhatsapp();
  service.client.query = vi.fn(async () => ({}));
  service.client.signalRepository.lidMapping.getLIDForPN = async () => Promise.reject(new Error('no mapping'));
  service.client.signalRepository.encryptMessage = async ({ jid }: any) => Promise.reject(new Error(`no session ${jid}`));
  vi.useFakeTimers();
  try {
    expect(await service.offerCall({ number: '15550100002' })).toMatchObject({ jid: '15550100002@s.whatsapp.net' });
  } finally {
    vi.useRealTimers();
  }
  expect(lines.join()).toContain('…0002');
  expect(lines.join()).not.toMatch(/1555010000|CALLDEBUG|CALLGOLD/);
});

describe('an account that cannot connect because of its proxy', () => {
  /** Its row in the database, and what is told of it. */
  function starting(row: any, proxy: any, server?: any) {
    const phone = account(proxy, server);
    phone.service.instance.ownerJid = '15550100001@s.whatsapp.net';
    const instance = {
      // As slow as a database: two that read at once see the same.
      findUnique: async () => (await new Promise((resolve) => setTimeout(resolve, 5)), { ...row }),
      update: async ({ data }: any) => Object.assign(row, data),
    };
    const { prismaRepository } = phone.service;
    phone.service.prismaRepository = new Proxy({}, {
      get: (_, model) => (model === 'instance' ? instance : prismaRepository[model]),
    });
    const told: any[] = [];
    phone.service.sendDataWebhook = (event: string, data: any) => void (event === 'connection.update' && told.push(data));
    return { ...phone, told };
  }
  const EMPTY_LIST = { HOST: 'http://127.0.0.1:1/proxyscrape' };
  const own = { enabled: true, host: '192.0.2.2', port: '3128', protocol: 'http', username: '', password: '' };
  /** For what must not happen: it waits for nothing that must. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

  it.each([
    ['its list does not answer', EMPTY_LIST, undefined],
    ['its settings cannot be read', {}, async () => Promise.reject(new Error('Connection terminated'))],
  ])('is stored as closed when %s at boot, is told once, and is tried again', async (_, server, read: any) => {
    const row: any = { connectionStatus: 'open', sendStop: '429', disconnectionObject: null };
    const { service, stored, told } = starting(row, null, server);
    if (read) stored.read = read;

    await expect(service.connectAtBoot(true, async () => undefined)).resolves.toBeUndefined();
    await until(() => expect(told).toEqual([{ instance: 'proxied', state: 'close' }]));
    // With the note, the next start of the server connects it although sending is paused.
    expect(row).toMatchObject({ connectionStatus: 'close', disconnectionObject: '{"reconnect":"pending"}' });
    expect(service.isReconnecting).toBe(true);

    await expect(service.connectToWhatsapp()).rejects.toMatchObject({ status: read ? 500 : 424 });
    await settled();
    expect(told).toHaveLength(1);
    expect(refs.configs).toEqual([]);
  });

  it('is starting until it has its first connection, also while it waits for another try', async () => {
    const late = starting({ connectionStatus: 'open' }, null, EMPTY_LIST).service;
    expect(late.isStarting).toBe(false);
    let turn!: () => void;
    const boot = late.connectAtBoot(true, () => new Promise<void>((resolve) => (turn = resolve)));
    expect(late.isStarting).toBe(true);
    turn();
    await boot;
    expect(late.isStarting).toBe(true);
    await late.stop();
    expect(late.isStarting).toBe(false);

    const { service } = starting({ connectionStatus: 'open' }, null);
    await service.connectAtBoot(true, async () => undefined);
    expect(service.client).toBeDefined();
    service.stateConnection = { state: 'connecting' };
    expect(service.isStarting).toBe(true);
    // Without a linked phone it waits for somebody, and not for WhatsApp.
    const { authState } = service.client;
    const me = { id: '15550100001:1@s.whatsapp.net' };
    for (const creds of [{}, { me, pairingCode: 'ABCD1234' }]) {
      service.client.authState = { creds };
      expect(service.isStarting).toBe(false);
    }
    service.client.authState = authState;
    await service.connectionUpdate({ connection: 'open' }).catch(() => undefined);
    service.stateConnection = { state: 'connecting' };
    expect(service.isStarting).toBe(false);

    // Another phone is linked: it has a first connection again.
    await service.connectionUpdate({ qr: 'made-up' }).catch(() => undefined);
    service.stateConnection = { state: 'connecting' };
    expect(service.isStarting).toBe(true);
  });

  it('is not starting when the server stopped with its first QR code on the screen', async () => {
    const { service } = starting({ connectionStatus: 'connecting' }, null);
    delete service.instance.ownerJid;
    void service.connectAtBoot(true, () => new Promise(() => undefined));
    expect(service.isStarting).toBe(false);
    await service.stop();
  });

  it('is not starting after somebody closes the session, although its turn had not come', async () => {
    const { service } = starting({ connectionStatus: 'open' }, null);
    void service.connectAtBoot(true, () => new Promise(() => undefined));
    expect(service.isStarting).toBe(true);
    await service.stop();
    expect(service.isStarting).toBe(false);
  });

  it('is not starting when it is left closed because no phone is linked', async () => {
    const { service } = starting({ connectionStatus: 'close' }, null);
    await service.connectAtBoot(false, async () => undefined);
    expect(service.client).toBeUndefined();
    expect(service.isStarting).toBe(false);
  });

  it('is tried again after a restart although the limit of reconnections had stopped it', async () => {
    const stopped = '{"reconnect":"stopped"}';
    const row: any = { connectionStatus: 'close', sendStop: null, disconnectionObject: stopped };
    const { service, told } = starting(row, null, EMPTY_LIST);
    await expect(service.connectToWhatsapp()).rejects.toMatchObject({ status: 424 });
    await until(() => expect(row.disconnectionObject).toBe('{"reconnect":"pending"}'));
    expect(told).toEqual([]);
  });

  it('is told once when two attempts fail together', async () => {
    const { service, told } = starting({ connectionStatus: 'open' }, null, EMPTY_LIST);
    await Promise.allSettled([service.connectToWhatsapp(), service.connectToWhatsapp()]);
    await until(() => expect(told).not.toEqual([]));
    await settled();
    expect(told).toHaveLength(1);
  });

  it('is stored as closed and told when the database that was down is back', async () => {
    const row: any = { connectionStatus: 'open', sendStop: null, disconnectionObject: null };
    const { service, stored, told } = starting(row, null);
    const instance = service.prismaRepository.instance;
    const { findUnique } = instance;
    const down = async () => Promise.reject(Object.assign(new Error('Connection terminated'), { code: 'P1001' }));
    stored.read = down;
    instance.findUnique = down;
    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    await settled();
    expect(told).toEqual([]);
    instance.findUnique = findUnique;
    await until(() => expect(told).toEqual([{ instance: 'proxied', state: 'close' }]));
    expect(row.connectionStatus).toBe('close');
  });

  it('is told although the answer of the database is lost once its status is stored', async () => {
    const row: any = { connectionStatus: 'open', sendStop: null, disconnectionObject: null };
    const { service, told } = starting(row, null, EMPTY_LIST);
    const { instance } = service.prismaRepository;
    const { update } = instance;
    instance.update = async (change: any) => {
      await update(change);
      instance.update = update;
      throw Object.assign(new Error('Server has closed the connection'), { code: 'P1017' });
    };
    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    await until(() => expect(told).toEqual([{ instance: 'proxied', state: 'close' }]));
  });

  it('is told once when it was connected and cannot start again, and nothing before', async () => {
    const row: any = { connectionStatus: 'open', sendStop: null, disconnectionObject: null };
    const { service, stored, told } = starting(row, own);
    const closes = () => told.filter(({ state }) => state === 'close');
    // There is no proxy at that address: it closes at once, and it will be tried again.
    await service.connectToWhatsapp();
    await until(() => expect(service.reconnectTimer).toBeDefined());
    await until(() => expect(row.connectionStatus).toBe('close'));
    await settled();
    expect(told.at(-1)).toMatchObject({ state: 'connecting' });
    expect(closes()).toEqual([]);

    const { read } = stored;
    const down = async () => Promise.reject(new Error('Connection terminated'));
    for (const times of [1, 2]) {
      stored.read = down;
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(service.connectToWhatsapp()).rejects.toBeDefined();
        await until(() => expect(closes()).toHaveLength(times));
        await settled();
        expect(closes()).toHaveLength(times);
      }
      // Once it has connected again, another fall is told too.
      stored.read = read;
      await service.connectToWhatsapp();
      await until(() => expect(service.reconnectTimer).toBeDefined());
      await settled();
    }
  });

  it('says why although its status cannot be stored', async () => {
    const { service } = starting({ connectionStatus: 'open' }, null, EMPTY_LIST);
    service.persistConnectionStatus = async () => Promise.reject(new Error('Connection terminated'));
    await expect(service.connectToWhatsapp()).rejects.toMatchObject({ status: 424 });
    await settled();
  });

  it('is still open when the previous connection is, and closed when that one was restarting', async () => {
    const row: any = { connectionStatus: 'open', sendStop: null, disconnectionObject: null };
    const { service, stored, told } = starting(row, own);
    await service.connectToWhatsapp();
    // There is no proxy at that address: it closes at once.
    await until(() => expect(service.reconnectTimer).toBeDefined());
    await settled();
    service.stateConnection = { state: 'open', statusReason: 200 };
    Object.assign(row, { connectionStatus: 'open' });
    told.length = 0;
    stored.read = async () => Promise.reject(new Error('Connection terminated'));

    await expect(service.connectToWhatsapp()).rejects.toBeDefined();
    await settled();
    expect(row.connectionStatus).toBe('open');
    expect(told).toEqual([]);

    await expect(service.restartConnection()).rejects.toBeDefined();
    await until(() => expect(told).toEqual([expect.objectContaining({ state: 'close' })]));
    expect(row.connectionStatus).toBe('close');
  });
});
