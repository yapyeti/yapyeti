import { AsyncLocalStorage } from 'async_hooks';
import { execFileSync, spawn } from 'child_process';
import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import express from 'express';
import { mkdirSync, writeFileSync } from 'fs';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { DATABASE_URI as SHARED_URI, databaseClient } from './env';

// Real HTTP route, controller, Baileys service and Postgres; only the WhatsApp transport, the clock and the draws are
// simulated.
const refs = vi.hoisted(() => ({ socket: null as any, controller: null as any, instances: {} as Record<string, any> }));
vi.mock('baileys', async (original) => ({ ...((await original()) as any), default: () => refs.socket }));
vi.mock('@api/server.module', () => ({
  waMonitor: { waInstances: refs.instances },
  chatbotController: { emit: vi.fn(async () => undefined) },
  eventManager: { emit: vi.fn(async () => undefined) },
  get sendMessageController() {
    return refs.controller;
  },
}));
vi.mock('@utils/fetchLatestWaWebVersion', () => ({
  fetchLatestWaWebVersion: vi.fn(async () => ({ version: [2, 3000, 1], isLatest: true })),
}));
vi.mock('@utils/use-multi-file-auth-state-prisma', () => ({
  default: vi.fn(async () => ({
    state: { creds: {}, keys: { get: async () => ({}), set: async () => undefined } },
    saveCreds: vi.fn(async () => undefined),
  })),
}));

type Event = { at: number; type: string; jid: string; id?: string };
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
// Its own database: hundreds of messages here would change the planner statistics other suites check.
const databaseName = `pace_${suffix}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;
let now = Date.now();
let db: any;
let clock: any;
let limitsModule: any;
let Service: any;
let ConfigService: any;
let server: any;
let url: string;

/**
 * Each request draws from its own sequence, the same in every run. One sequence for all would not be enough: which of
 * two simultaneous requests draws first changes from run to run.
 */
const draws = new AsyncLocalStorage<() => number>();
function sequenceOf(seed: string) {
  let count = 0;
  return () => createHash('sha256').update(`${seed}/${count++}`).digest().readUInt32BE() / 2 ** 32;
}

beforeAll(async () => {
  const env = { ...process.env, DATABASE_PROVIDER: 'postgresql', DATABASE_CONNECTION_URI: DATABASE_URI };
  // Creates the database. The global setup already copied the migrations of the provider.
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  Object.assign(process.env, {
    DATABASE_PROVIDER: 'postgresql',
    DATABASE_CONNECTION_URI: DATABASE_URI,
    DATABASE_SAVE_DATA_INSTANCE: 'true',
    DATABASE_SAVE_DATA_NEW_MESSAGE: 'true',
    DATABASE_SAVE_IS_ON_WHATSAPP: 'false',
    LOG_LEVEL: 'ERROR',
  });
  ({ clock } = await import('@api/services/send-pace'));
  limitsModule = await import('@api/services/send-limits');
  ({ BaileysStartupService: Service } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service'));
  ({ ConfigService } = await import('@config/env.config'));
  const { SendMessageController } = await import('@api/controllers/sendMessage.controller');
  const { MessageRouter } = await import('@api/routes/sendMessage.router');
  const { PrismaRepository } = await import('@api/repository/repository.service');
  db = new PrismaRepository(new ConfigService());
  refs.controller = new SendMessageController({ waInstances: refs.instances } as any);

  // Only the holder of the turn waits, so a wait just moves the simulated time forward.
  clock.now = () => now;
  clock.random = () => draws.getStore()();
  clock.sleep = async (ms: number, signal: AbortSignal) => {
    await new Promise((resolve) => setImmediate(resolve));
    if (signal.aborted) throw signal.reason;
    now += ms;
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => draws.run(sequenceOf(req.get('x-draws')), next));
  app.use('/message', new MessageRouter().router);
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
    res.status(err.status || 500).json({ message: err.message });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.close();
  await db?.$disconnect();
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.end();
});

async function start(name: string, pace: Record<string, number> = {}) {
  const instanceName = `${name}-${suffix}`;
  const sendLimits = limitsModule.withFullPace({ perMinute: 60, perDay: 2000, unknownPerDay: 0, typingMs: 3000, pace });
  const row = await db.instance.create({ data: { name: instanceName, sendLimits } });
  const events: Event[] = [];
  const processors: Array<(events: any) => any> = [];
  let sent = 0;
  refs.socket = {
    ws: Object.assign(new EventEmitter(), { close: () => undefined }),
    user: { id: '1000:1@s.whatsapp.net' },
    ev: { process: (cb: any) => processors.push(cb), emit: () => undefined },
    onWhatsApp: async (...jids: string[]) => jids.map((jid) => ({ exists: true, jid })),
    presenceSubscribe: async () => undefined,
    sendPresenceUpdate: async (type: string, jid: string) => void events.push({ at: now, type, jid }),
    readMessages: async (keys: any[]) => void events.push({ at: now, type: 'read', jid: keys[0].remoteJid }),
    sendMessage: async (jid: string, content: any) => {
      const id = `OUT-${++sent}`;
      events.push({ at: now, type: 'sent', jid, id });
      return {
        key: { id, remoteJid: jid, fromMe: true },
        message: { conversation: content.text },
        messageTimestamp: Math.floor(now / 1000),
        status: 1,
      };
    },
    signalRepository: { lidMapping: {} },
    end: () => undefined,
  };
  const cache = { get: async () => undefined, set: async () => undefined };
  const emitter = { emit: () => true };
  const service = new Service(new ConfigService(), emitter, db, cache, cache, cache, {});
  service.setInstance({ instanceName, instanceId: row.id, integration: 'WHATSAPP-BAILEYS' });
  refs.instances[instanceName] = service;
  await service.connectToWhatsapp();

  let incoming = 0;
  const receive = async (jid: string, text: string) => {
    const key = { id: `IN-${++incoming}`, remoteJid: jid, fromMe: false };
    const message = { key, messageTimestamp: Math.floor(now / 1000), message: { conversation: text }, pushName: 'x' };
    for (const cb of processors) await cb({ 'messages.upsert': { type: 'notify', messages: [message] } });
    await service.eventProcessingQueue;
  };
  let asked = 0;
  const post = async (jid: string, text: string, signal?: AbortSignal) => {
    const askedAt = now;
    const res = await fetch(`${url}/message/sendText/${instanceName}`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-draws': `${name}/${++asked}` },
      // Every request asks for a fixed delay: the pace must win over it.
      body: JSON.stringify({ number: jid, text, delay: 1200, linkPreview: false }),
    });
    const body: any = await res.json();
    return { status: res.status, retryAfter: Number(res.headers.get('retry-after')), body, askedAt, jid, text };
  };
  const reservations = async () => (await db.instance.findUnique({ where: { id: row.id } })).sendRevision as number;
  return { events, receive, post, reservations };
}

const chatOf = (n: number) => `${1001 + n}@s.whatsapp.net`;
const average = (values: number[]) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);

function save(file: string, content: string) {
  const dir = process.env.PACE_REPORT_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${file}`, content);
}

it('paces 200 replies over HTTP across several chats', async () => {
  const { events, receive, post } = await start('pace');
  const lengths = [2, 12, 25, 40, 60, 80, 100, 160, 300, 600];
  const rows: any[] = [];
  // Two requests at a time to different chats, as an integration would do.
  for (let i = 0; i < 200; i += 2) {
    const pair = [i, i + 1];
    for (const n of pair) await receive(chatOf(n % 8), 'p'.repeat((n * 37) % 180));
    now += 500;
    const from = events.length;
    const answers = await Promise.all(pair.map((n) => post(chatOf(n % 8), 'x'.repeat(lengths[Math.floor(n / 2) % 10]))));
    const recent = events.slice(from);
    for (const answer of answers) {
      expect(answer.status, JSON.stringify(answer.body)).toBe(201);
      const own = recent.filter((event) => event.jid === answer.jid);
      const at = (type: string) => own.find((event) => event.type === type).at;
      rows.push({
        chat: answer.jid.slice(0, 4),
        length: answer.text.length,
        read: at('composing') - at('read'),
        typing: at('sent') - at('composing'),
        pauses: own.filter((event) => event.type === 'paused').length - 1,
        total: at('sent') - answer.askedAt,
        order: own.map((event) => event.type),
        sentAt: at('sent'),
      });
    }
  }
  rows.sort((a, b) => a.sentAt - b.sentAt);
  const table = rows.map((r, i) => [i + 1, r.chat, r.length, r.read, r.typing, r.pauses, r.total].join(','));
  save('pace-200.csv', ['n,chat,length,read_ms,typing_ms,pauses,total_ms', ...table].join('\n') + '\n');

  expect(rows).toHaveLength(200);
  for (const row of rows) {
    expect(row.order[0]).toBe('read');
    expect(row.order.slice(-2)).toEqual(['paused', 'sent']);
    expect(row.typing).toBeGreaterThanOrEqual(1500);
    expect(row.typing).toBeLessThanOrEqual(20000);
  }
  const typingOf = (length: number) => rows.filter((row) => row.length === length).map((row) => row.typing);
  // Grows with the length until the maximum, reached at 100 characters: 5 characters per second, give or take 30 %
  // without going past 20 seconds, which lowers the middle of the last two.
  const middles = { 12: 2400, 25: 5000, 40: 8000, 60: 12000, 80: 15600, 100: 17000 };
  const averages = Object.keys(middles).map((length) => average(typingOf(Number(length))));
  expect([...averages].sort((a, b) => a - b)).toEqual(averages);
  Object.values(middles).forEach((middle, i) => {
    expect(averages[i] / middle).toBeGreaterThan(0.88);
    expect(averages[i] / middle).toBeLessThan(1.12);
  });
  for (const length of lengths) expect(new Set(typingOf(length)).size).toBeGreaterThanOrEqual(18);

  let owner: string | undefined;
  let lastSent: Event | undefined;
  for (const event of events) {
    if (event.type === 'composing') {
      expect(owner ?? event.jid).toBe(event.jid);
      if (!owner && lastSent && lastSent.jid !== event.jid) expect(event.at - lastSent.at).toBeGreaterThanOrEqual(1000);
      owner = event.jid;
    }
    if (event.type === 'sent') {
      expect(owner).toBe(event.jid);
      owner = undefined;
      lastSent = event;
    }
  }
}, 60_000);

it('measures 160-character replies: throughput, the third one at once and the worst case', async () => {
  const report: string[] = [];
  for (const maxQueueMs of [30_000, 60_000]) {
    const { events, receive, post, reservations } = await start(`burst-${maxQueueMs}`, { maxQueueMs });
    const thirds: number[] = [];
    const refused: number[] = [];
    const waits: number[] = [];
    let retryAfter = 0;
    for (let round = 0; round < 20; round++) {
      for (const n of [0, 1, 2]) await receive(chatOf(n), 'hola, ¿me lo confirmas?');
      const before = now;
      const from = events.length;
      const reserved = await reservations();
      let turnedAway = 0;
      // Time stands still until the three requests are in the queue or refused: only then are they simultaneous.
      const simulated = clock.sleep;
      clock.sleep = async (ms: number, signal: AbortSignal) => {
        while ((await reservations()) - reserved + turnedAway < 3) await new Promise((resolve) => setTimeout(resolve, 2));
        clock.sleep = simulated;
        return simulated(ms, signal);
      };
      const answers = await Promise.all(
        [0, 1, 2].map(async (n) => {
          const answer = await post(chatOf(n), 'x'.repeat(160));
          if (answer.status !== 201) turnedAway++;
          const sent = events.slice(from).find((event) => event.type === 'sent' && event.jid === answer.jid);
          return { ...answer, took: (sent?.at ?? now) - before };
        }),
      );
      const accepted = answers.filter((answer) => answer.status === 201);
      refused.push(answers.length - accepted.length);
      waits.push(...accepted.map((answer) => answer.took));
      if (accepted.length === 3) thirds.push(Math.max(...accepted.map((answer) => answer.took)));
      for (const answer of answers.filter((item) => item.status !== 201)) {
        expect(answer.status).toBe(429);
        expect(answer.retryAfter).toBeGreaterThan(0);
        retryAfter = Math.max(retryAfter, answer.retryAfter);
      }
      now += 60_000;
    }
    const third = thirds.length ? `${average(thirds)} avg, ${Math.max(...thirds)} max` : 'always refused';
    report.push(
      `maxQueueMs=${maxQueueMs} refused=${refused.reduce((a, b) => a + b, 0)}/60 third_ms=${third} ` +
        `worst_ms=${Math.max(...waits)} max_retry_after_s=${retryAfter}`,
    );
    expect(Math.max(...waits)).toBeLessThanOrEqual(maxQueueMs + 28_000);
  }

  const { receive, post } = await start('throughput');
  const begin = now;
  for (let i = 0; i < 40; i++) {
    await receive(chatOf(i % 5), 'hola');
    expect((await post(chatOf(i % 5), 'x'.repeat(160))).status).toBe(201);
  }
  report.push(`throughput_160_chars_per_minute=${(40 / ((now - begin) / 60_000)).toFixed(2)}`);
  save('pace-burst.txt', report.join('\n') + '\n');
}, 60_000);

it('does not deliver a request whose HTTP connection is closed while it waits', async () => {
  const { events, receive, post } = await start('hang-up');
  await receive(chatOf(0), 'hola');
  const simulated = clock.sleep;
  let typing: () => void;
  const started = new Promise<void>((resolve) => (typing = resolve));
  // Real waits here: the connection has to close in the middle of one.
  clock.sleep = async (_ms: number, signal: AbortSignal) => {
    typing();
    if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    throw signal.reason;
  };
  try {
    const hangUp = new AbortController();
    const request = post(chatOf(0), 'uno', hangUp.signal);
    await started;
    hangUp.abort();
    await expect(request).rejects.toThrow();
  } finally {
    clock.sleep = simulated;
  }
  expect((await post(chatOf(1), 'dos')).status).toBe(429); // A stranger, and unknownPerDay is 0.
  await receive(chatOf(0), 'sigo aquí');
  expect((await post(chatOf(0), 'tres')).status).toBe(201);
  expect(events.filter((event) => event.type === 'sent')).toHaveLength(1);
}, 30_000);

it.each(['SIGTERM', 'SIGKILL'] as const)('a restart by %s while a send waits delivers nothing, then or later', async (signal) => {
  const name = `restart-${signal}-${suffix}`;
  const sendLimits = limitsModule.withFullPace({ perMinute: 60, perDay: 2000, unknownPerDay: 9, typingMs: 3000, pace: {} });
  const { id } = await db.instance.create({ data: { name, sendLimits } });
  let output = '';
  const boot = async () => {
    output = '';
    const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/pace-server.ts'], {
      env: { ...process.env, PACE_INSTANCE: id },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    child.stdout.on('data', (chunk) => (output += chunk));
    await vi.waitFor(() => expect(output).toContain('READY'), { timeout: 30_000, interval: 50 });
    return child;
  };

  const first = await boot();
  const [, port] = /READY (\d+)/.exec(output);
  const exited = new Promise((resolve) => first.once('exit', resolve));
  const request = fetch(`http://127.0.0.1:${port}`).then(
    async (res) => `${res.status} ${await res.text()}`,
    () => 'connection cut',
  );
  await vi.waitFor(() => expect(output).toContain('composing'), { timeout: 15_000, interval: 50 });
  first.kill(signal);
  const answer = await request;
  await exited;
  if (signal === 'SIGTERM') expect(answer).toMatch(/^400 .*não foi enviada/);
  else expect(answer).toBe('connection cut');
  expect(output).not.toContain('SENT');

  const second = await boot();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(output).not.toContain('SENT');
  second.kill('SIGKILL');
}, 60_000);
