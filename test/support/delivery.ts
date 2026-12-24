import { execFileSync } from 'child_process';
import { EventEmitter } from 'events';
import express from 'express';
import type { AddressInfo, Socket } from 'net';
import { connect, createServer } from 'net';
import { vi } from 'vitest';

import { DATABASE_URI as SHARED_URI, databaseClient } from '../integration/env';

/**
 * Real channel service, API routes, webhook delivery and Postgres. Only the WhatsApp transport and the storage
 * server are simulated. The database is reached through a local proxy, so a test can cut it without stopping it.
 */
const refs = vi.hoisted(() => ({
  sockets: {} as Record<string, any>,
  instances: {} as Record<string, any>,
  controllers: {} as Record<string, any>,
  /** Stored credentials of an instance. Without them, a linked phone. */
  creds: {} as Record<string, any>,
  channel: null as any,
  webhook: null as any,
  prisma: null as any,
  bots: vi.fn(async (..._args: any[]) => undefined),
  uploads: vi.fn(async (..._args: any[]) => undefined),
  /** The notices that have not arrived yet, with their instance. */
  onTheirWay: new Map<Promise<void>, string>(),
}));

// Each instance gets its own socket, also when it reconnects while another one is being tested.
vi.mock('baileys', async (original) => ({
  ...((await original()) as any),
  default: ({ auth }: any) => refs.sockets[auth.creds.instanceId],
}));
vi.mock('@api/server.module', () => ({
  waMonitor: { waInstances: refs.instances },
  chatbotController: { emit: refs.bots },
  get channelController() {
    return refs.channel;
  },
  eventManager: {
    emit: (event: any) => {
      const sent = refs.webhook.emit(event).finally(() => refs.onTheirWay.delete(sent));
      refs.onTheirWay.set(sent, event.instanceName);
      return sent;
    },
  },
  get prismaRepository() {
    return refs.prisma;
  },
  get sendMessageController() {
    return refs.controllers.send;
  },
  get chatController() {
    return refs.controllers.chat;
  },
  get callController() {
    return refs.controllers.call;
  },
}));
vi.mock('@api/integrations/storage/s3/libs/minio.server', () => ({
  uploadFile: refs.uploads,
  deleteInstanceFiles: async () => 0,
  getObjectUrl: async (name: string) => `https://files.example.test/${name}`,
}));
vi.mock('@utils/fetchLatestWaWebVersion', () => ({
  fetchLatestWaWebVersion: vi.fn(async () => ({ version: [2, 3000, 1], isLatest: true })),
}));
vi.mock('@utils/use-multi-file-auth-state-prisma', () => ({
  default: vi.fn(async (instanceId: string) => ({
    state: {
      creds: { me: { id: 'me' }, ...refs.creds[instanceId], instanceId },
      keys: { get: async () => ({}), set: async () => undefined },
    },
    saveCreds: vi.fn(async () => undefined),
    removeCreds: vi.fn(async () => undefined),
  })),
}));

export const ME = { id: '1000:1@s.whatsapp.net', lid: '9000:1@lid' };
export const seconds = () => Math.floor(Date.now() / 1000);

/** Postgres behind a TCP proxy. `cut` closes every connection and refuses new ones. */
async function cuttableDatabase(target: URL) {
  const open = new Set<Socket>();
  let down = false;
  const proxy = createServer((client) => {
    if (down) return client.destroy();
    const upstream = connect(Number(target.port), target.hostname);
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ]) {
      open.add(from);
      from.on('error', () => undefined).on('close', () => (open.delete(from), to.destroy()));
      from.pipe(to);
    }
  });
  proxy.listen(0, '127.0.0.1');
  await new Promise((resolve) => proxy.once('listening', resolve));
  return {
    port: String((proxy.address() as AddressInfo).port),
    cut: () => {
      down = true;
      for (const socket of open) socket.destroy();
    },
    restore: () => void (down = false),
    close: () => (open.forEach((socket) => socket.destroy()), proxy.close()),
  };
}

export async function startDelivery(env: Record<string, string> = {}) {
  const databaseName = `delivery_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const direct = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` });
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], {
    env: { ...process.env, DATABASE_PROVIDER: 'postgresql', DATABASE_CONNECTION_URI: direct.href },
    stdio: 'pipe',
  });
  const database = await cuttableDatabase(direct);
  Object.assign(process.env, {
    DATABASE_PROVIDER: 'postgresql',
    DATABASE_CONNECTION_URI: Object.assign(new URL(direct), { hostname: '127.0.0.1', port: database.port }).href,
    DATABASE_SAVE_DATA_INSTANCE: 'true',
    DATABASE_SAVE_DATA_NEW_MESSAGE: 'true',
    DATABASE_SAVE_MESSAGE_UPDATE: 'true',
    DATABASE_SAVE_DATA_CONTACTS: 'true',
    DATABASE_SAVE_DATA_CHATS: 'true',
    DATABASE_SAVE_DATA_HISTORIC: 'true',
    DATABASE_SAVE_IS_ON_WHATSAPP: 'false',
    DATABASE_DELETE_MESSAGE: 'false',
    CACHE_REDIS_ENABLED: 'false',
    CACHE_LOCAL_ENABLED: 'true',
    OUTBOUND_ALLOW_PRIVATE_NETWORK: 'true',
    LOG_LEVEL: process.env.DELIVERY_LOG ?? '',
    ...env,
  });

  const { ConfigService } = await import('@config/env.config');
  const { PrismaRepository } = await import('@api/repository/repository.service');
  const { CacheService } = await import('@api/services/cache.service');
  const { CacheEngine } = await import('@cache/cacheengine');
  const { WebhookController } = await import('@api/integrations/event/webhook/webhook.controller');
  const { BaileysStartupService } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service');
  const { SendMessageController } = await import('@api/controllers/sendMessage.controller');
  const { ChatController } = await import('@api/controllers/chat.controller');
  const { CallController } = await import('@api/controllers/call.controller');
  const { MessageRouter } = await import('@api/routes/sendMessage.router');
  const { ChatRouter } = await import('@api/routes/chat.router');
  const { CallRouter } = await import('@api/routes/call.router');

  const config = new ConfigService();
  const db: any = (refs.prisma = new PrismaRepository(config));
  const monitor: any = { waInstances: refs.instances };
  refs.webhook = new WebhookController(db, monitor);
  refs.controllers.send = new SendMessageController(monitor);
  refs.controllers.chat = new ChatController(monitor);
  refs.controllers.call = new CallController(monitor);

  const app = express();
  app.use(express.json({ limit: '50mb' }));
  const received: any[] = [];
  app.post('/hook', (req, res) => {
    received.push(req.body);
    res.end();
  });
  app.use('/message', new MessageRouter().router);
  app.use('/chat', new ChatRouter().router);
  app.use('/call', new CallRouter().router);
  // Same answer as src/main.ts.
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
    res
      .status(err.status || 500)
      .json({ status: err.status || 500, error: err.error, response: { message: err.message } });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let sent = 0;
  const sentMessage = (jid: string, content: any) => {
    const key = { id: `OUT-${++sent}`, remoteJid: jid, fromMe: true };
    const messageTimestamp = seconds();
    if (content.edit || content.delete) {
      const protocolMessage = content.edit
        ? { key: content.edit, type: 14, editedMessage: { conversation: content.text } }
        : { key: content.delete, type: 0 };
      return { key, messageTimestamp, message: { protocolMessage } };
    }
    const message = content.audio ? { audioMessage: { ptt: true, seconds: 1 } } : { conversation: content.text };
    return { key, message, messageTimestamp, status: 1 };
  };

  const start = async (name: string, instance: Record<string, any> = {}) => {
    const instanceName = `${name}-${databaseName}`;
    const row = await db.instance.create({ data: { name: instanceName, ...instance } });
    await db.webhook.create({
      data: { instanceId: row.id, url: `${url}/hook`, enabled: true, events: WebhookController.events },
    });
    const processors: Array<(events: any) => any> = [];
    const socket: any = {
      ws: Object.assign(new EventEmitter(), { close: () => undefined }),
      user: ME,
      ev: { process: (handler: any) => processors.push(handler), emit: () => undefined, on: () => undefined, flush: () => false },
      onWhatsApp: async (...jids: string[]) => jids.map((jid) => ({ exists: true, jid })),
      presenceSubscribe: async () => undefined,
      sendPresenceUpdate: async () => undefined,
      profilePictureUrl: async () => undefined as string,
      readMessages: vi.fn(async () => undefined),
      sendReceipts: vi.fn(async () => undefined),
      groupMetadata: vi.fn(async (id: string) => ({ id, subject: 'Team', participants: [] as any[] })),
      /** What WhatsApp got, in order. The service wraps `sendMessage`, so its calls are noted here. */
      sent: [] as string[],
      sendMessage: vi.fn(async (jid: string, content: any) => {
        socket.sent.push(`${jid} ${content.audio ? 'audio' : 'text'}`);
        return sentMessage(jid, content);
      }),
      query: vi.fn(async () => ({})),
      signalRepository: { lidMapping: { getPNForLID: async () => undefined, getLIDForPN: async () => undefined } },
      end: () => undefined,
    };
    refs.sockets[row.id] = socket;
    const cache = () => new CacheService(new CacheEngine(config, 'test').getEngine());
    const service: any = new BaileysStartupService(
      config,
      { emit: () => true } as any,
      db,
      cache(),
      cache(),
      new CacheService(new CacheEngine(config, 'baileys').getEngine()),
      {} as any,
    );
    service.setInstance({ instanceName, instanceId: row.id, integration: 'WHATSAPP-BAILEYS' });
    service.instance.wuid = '1000@s.whatsapp.net';
    refs.instances[instanceName] = service;
    await service.connectToWhatsapp();
    // The settings it reads without waiting, such as the webhook one.
    await vi.waitFor(() => (service.localWebhook.enabled ? undefined : Promise.reject(new Error('loading'))));

    const where = { instanceId: row.id };
    const settle = () => service.eventProcessingQueue;
    const hooks = (event: string) =>
      received.filter((body) => body.instance === instanceName && body.event === event).map((body) => body.data);
    let later = 0;
    /**
     * The service does not wait for its notices. What `check` expects arrives, and it still holds once a later notice
     * and all the ones before it have arrived: nothing else came, also when it expects none.
     */
    const heard = async (check: () => void, timeout = 4000) => {
      await vi.waitFor(check, { timeout, interval: 50 });
      await settle();
      const n = ++later;
      void service.sendDataWebhook('application.startup', { n });
      const mine = () => [...refs.onTheirWay].filter(([, name]) => name === instanceName).map(([sent]) => sent);
      while (mine().length) await Promise.all(mine());
      if (!hooks('application.startup').some((notice) => notice.n === n)) throw new Error('The later notice is lost');
      check();
    };
    return {
      id: row.id as string,
      service,
      socket,
      processors,
      /** Raises Baileys events without waiting for them. */
      raise: (events: any) => void processors.at(-1)(events),
      settle,
      emit: async (events: any) => {
        await processors.at(-1)(events);
        await settle();
      },
      hooks,
      heard,
      messages: async () =>
        (await db.message.findMany({ where, orderBy: [{ messageTimestamp: 'asc' }, { id: 'asc' }] })) as any[],
      message: async (id: string) =>
        (await db.message.findFirst({ where: { ...where, key: { path: ['id'], equals: id } } })) as any,
      unread: async (remoteJid: string) =>
        (await db.chat.findFirst({ where: { ...where, remoteJid } }))?.unreadMessages as number,
      addChat: (remoteJid: string) => db.chat.create({ data: { ...where, remoteJid } }),
      post: async (path: string, body: any) => {
        const res = await fetch(`${url}${path}/${instanceName}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: res.status, retryAfter: res.headers.get('retry-after'), body: (await res.json()) as any };
      },
    };
  };

  return {
    db,
    config,
    database,
    refs,
    start,
    stop: async () => {
      server.close();
      database.close();
      await db.$disconnect();
      const admin = databaseClient(SHARED_URI);
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    },
  };
}

export type Delivery = Awaited<ReturnType<typeof startDelivery>>;

let received = 0;
/** A message as Baileys delivers it. */
export function incoming(remoteJid: string, content: any = 'hola', extra: any = {}) {
  const { key, ...rest } = extra;
  return {
    key: { id: `IN-${++received}`, remoteJid, fromMe: false, ...key },
    message: typeof content === 'string' ? { conversation: content } : content,
    messageTimestamp: seconds(),
    pushName: 'Contact',
    ...rest,
  };
}
export const upsert = (...messages: any[]) => ({ 'messages.upsert': { type: 'notify', messages } });

/** Waits until `check` stops throwing. */
export const eventually = (check: () => any, timeout = 4000) => vi.waitFor(check, { timeout, interval: 50 });
