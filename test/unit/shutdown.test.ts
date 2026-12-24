import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as really } from 'node:timers/promises';
import { inspect } from 'node:util';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { WebhookController } from '@api/integrations/event/webhook/webhook.controller';
import { track } from '@api/services/send-pace';
import { configService } from '@config/env.config';
import { onStopSignal } from '@config/shutdown.config';

let logged = '';
let stop: () => Promise<void>;
let stopReceiving: ReturnType<typeof vi.fn>;
let exit: ReturnType<typeof vi.spyOn>;
let answers: ServerResponse[] = [];
let server: ReturnType<typeof createServer>;
let hook: WebhookController;

beforeEach(async () => {
  logged = '';
  answers = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => void (logged += args.map((arg) => inspect(arg)).join(' ')));
  exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
  const on = vi.spyOn(process, 'on').mockImplementation(((_signal: string, handler: any) => {
    stop = handler;
    return process;
  }) as any);
  stopReceiving = vi.fn(async () => undefined);
  onStopSignal({ close: vi.fn() } as any, undefined, stopReceiving as any);
  on.mockRestore();

  server = createServer((_req, res) => void answers.push(res)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) => {
    if (key === 'OUTBOUND') return { ALLOW_PRIVATE_NETWORK: true };
    if (key === 'WEBHOOK')
      return { GLOBAL: {}, EVENTS: {}, REQUEST: { TIMEOUT_MS: 60_000 }, RETRY: { MAX_ATTEMPTS: 1 } };
    return get(key);
  }) as any);
  const findUnique = async () => ({ enabled: true, url, events: ['MESSAGES_UPSERT'] });
  hook = new WebhookController(
    { webhook: { findUnique } } as any,
    { waInstances: { one: { instanceId: 'i' } } } as any,
  );
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const emit = (n: number) =>
  hook.emit({
    instanceName: 'one',
    origin: 'test',
    event: 'messages.upsert',
    data: { key: { remoteJid: '1@s.whatsapp.net' }, n },
    local: true,
  } as any);

// The first one: after a stop, no other send of this process starts.
it('a message without an answer leaves time to close the connections and send the events', async () => {
  let answer: () => void;
  const sent = track(() => new Promise<void>((resolve) => (answer = resolve)));
  void emit(1);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  stopReceiving.mockImplementation(() => new Promise(() => undefined));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  void stop();
  // The wait for the answers looks at the clock every 50 real milliseconds.
  const pass = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await really(150);
  };
  await pass(3500);
  expect(stopReceiving).not.toHaveBeenCalled();
  await pass(700);
  expect(stopReceiving).toHaveBeenCalled();
  await pass(3200);
  expect(logged).not.toContain('lost');
  await pass(1600);
  expect(exit).toHaveBeenCalledWith(0);
  answer();
  await sent;
});

it('a stop with nothing pending ends at once', async () => {
  const started = Date.now();
  await stop();
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  expect(Date.now() - started).toBeLessThan(1000);
});

it('a stop lets the events that wait leave', async () => {
  void emit(1);
  void emit(2);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  const stopped = stop();
  await new Promise((resolve) => setTimeout(resolve, 200));
  answers[0].end();
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1].end();
  await stopped;
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  expect(logged).not.toContain('lost');
});

it('a stop does not wait for longer than Docker, and says how many are lost', async () => {
  void emit(1);
  void emit(2);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  void stop();
  await vi.advanceTimersByTimeAsync(8000);
  expect(exit).toHaveBeenCalledWith(0);
  expect(logged).toContain('2 events of the local webhook of "one" are lost');
});

it('a stop closes the connections before it waits for the events, also the ones that arrive meanwhile', async () => {
  let closed: () => void;
  stopReceiving.mockImplementation(() => new Promise<void>((resolve) => (closed = resolve)));
  const stopped = stop();
  await vi.waitFor(() => expect(stopReceiving).toHaveBeenCalled());
  // What had arrived is still being stored, and its event comes now.
  void emit(1);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  closed();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(exit).not.toHaveBeenCalled();
  answers[0].end();
  await stopped;
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  expect(logged).not.toContain('lost');
});

it('a connection that never closes does not hold the stop', async () => {
  stopReceiving.mockImplementation(() => new Promise(() => undefined));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  void stop();
  await vi.advanceTimersByTimeAsync(3500);
  expect(exit).toHaveBeenCalledWith(0);
});
