import { Boom } from '@hapi/boom';
import axios from 'axios';
import { Agent } from 'http';
import { Readable } from 'stream';
import { beforeEach, expect, it, vi } from 'vitest';

const baileys = vi.hoisted(() => ({ message: vi.fn(), content: vi.fn() }));
vi.mock('baileys', async (original) => ({
  ...((await original()) as any),
  downloadMediaMessage: baileys.message,
  downloadContentFromMessage: baileys.content,
}));
vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import {
  downloadMediaContent,
  downloadMessageMedia,
  mediaLimits,
  MediaRefusedError,
} from '@api/integrations/channel/whatsapp/helpers/incomingMedia.helper';
import { EvoaiService } from '@api/integrations/chatbot/evoai/services/evoai.service';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

const limits = { maxBytes: 1000, idleMs: 100, totalMs: 300, bytesPerMs: 1, openMs: 80, reuploadMs: 50 };
const file = (fileLength?: any) =>
  ({ key: { id: 'FILE' }, message: { documentMessage: { url: 'x', mimetype: 'application/pdf', fileLength } } }) as any;
const never = () => new Promise<never>(() => undefined);
const reupload = vi.fn(never);

/** Sends `size` bytes every `everyMs`, and never ends. */
function endless(size: number, everyMs = 0) {
  const state = { sent: 0 };
  const stream = Readable.from(
    (async function* () {
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, everyMs));
        state.sent += size;
        yield Buffer.alloc(size);
      }
    })(),
  );
  return { stream, state };
}

/** Runs it with a clock that goes on only here, so that a stop of the machine takes no time from the deadlines. */
async function onSimulatedClock<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    let isOver = false;
    const result = run().finally(() => (isOver = true));
    result.catch(() => undefined);
    for (let ms = 0; ms < 10_000 && !isOver; ms += 10) {
      await vi.advanceTimersByTimeAsync(10);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it('gives a file that fits, as it came', async () => {
  baileys.message.mockResolvedValue(Readable.from([Buffer.from('two '), Buffer.from('parts')]));
  expect((await downloadMessageMedia(file(9), reupload, limits)).toString()).toBe('two parts');
});

it('cuts a file that does not end, whatever size it declares', async () => {
  for (const read of [
    () => downloadMessageMedia(file(10), reupload, limits),
    () => downloadMediaContent({} as any, 'document', limits),
  ]) {
    const { stream, state } = endless(300);
    baileys.message.mockResolvedValue(stream);
    baileys.content.mockResolvedValue(stream);
    await expect(read()).rejects.toBeInstanceOf(MediaRefusedError);
    expect(stream.destroyed).toBe(true);
    expect(state.sent).toBeLessThanOrEqual(limits.maxBytes + 600);
  }
});

it.each([[2000], ['2000'], [{ low: 0, high: 1, unsigned: true }]])(
  'does not download a file that declares more than the limit (%j)',
  async (length) => {
    await expect(downloadMessageMedia(file(length), reupload, limits)).rejects.toBeInstanceOf(MediaRefusedError);
    expect(baileys.message).not.toHaveBeenCalled();
  },
);

it('gives up on a file that stops, long before the time for all of it', async () => {
  const stopped = new Readable({ read: () => undefined });
  baileys.message.mockResolvedValueOnce(stopped);
  const patient = { ...limits, totalMs: 60_000 };
  await expect(downloadMessageMedia(file(), reupload, patient)).rejects.toThrow('in time');
  expect(stopped.destroyed).toBe(true);
}, 3000);

it('does not give up on a file that comes slower than that, but without stopping', async () => {
  const parts = (async function* () {
    for (let part = 0; part < 4; part++) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      yield Buffer.from('x');
    }
  })();
  baileys.message.mockResolvedValueOnce(Readable.from(parts));
  const patient = { ...limits, totalMs: 60_000 };
  expect(await onSimulatedClock(() => downloadMessageMedia(file(), reupload, patient))).toHaveLength(4);
});

it('gives up on a file that takes too long', async () => {
  const { stream } = endless(1, 20);
  baileys.message.mockResolvedValueOnce(stream);
  const patient = { ...limits, idleMs: 60_000 };
  await expect(downloadMessageMedia(file(), reupload, patient)).rejects.toThrow('in time');
  expect(stream.destroyed).toBe(true);
}, 3000);

it('waits longer for a large file that goes on coming', async () => {
  // 12 parts of 80 bytes every 40 ms: longer than the time for any file, at twice the slowest speed.
  const parts = (async function* () {
    for (let part = 0; part < 12; part++) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      yield Buffer.alloc(80);
    }
  })();
  baileys.message.mockResolvedValueOnce(Readable.from(parts));
  expect(await onSimulatedClock(() => downloadMessageMedia(file(960), reupload, limits))).toHaveLength(960);
});

it('does not wait for ever for the phone to send an expired file again', async () => {
  baileys.message.mockImplementation((message: any, _type: any, _options: any, ctx: any) =>
    ctx.reuploadRequest(message),
  );
  // Its own deadline, not the one of the whole download.
  const patient = { ...limits, totalMs: 60_000 };
  await expect(downloadMessageMedia(file(), reupload, patient)).rejects.toBeInstanceOf(MediaRefusedError);
  expect(reupload).toHaveBeenCalledTimes(1);
}, 3000);

it('a proxy has a short time to start, and what the phone takes to send the file again is not of it', async () => {
  const patient = { ...limits, totalMs: 60_000, reuploadMs: 5000 };
  const slowPhone = vi.fn(async (message: any) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return message;
  });
  baileys.message.mockImplementation(async (message: any, _type: any, _options: any, ctx: any) => {
    await ctx.reuploadRequest(message);
    return Readable.from([Buffer.from('again')]);
  });
  expect((await downloadMessageMedia(file(), slowPhone, patient, new Agent())).toString()).toBe('again');

  // The time starts again with the second attempt.
  baileys.message.mockImplementation(async (message: any, _type: any, _options: any, ctx: any) => {
    await ctx.reuploadRequest(message);
    return never();
  });
  await expect(downloadMessageMedia(file(), slowPhone, patient, new Agent())).rejects.toBeInstanceOf(MediaRefusedError);
}, 3000);

it.each([
  ['through a proxy', new Agent(), 'HTTP 403 through the proxy: Failed to fetch stream from https://mmg.whatsapp.net'],
  ['directly', undefined, 'Failed to fetch stream from https://mmg.whatsapp.net: HTTP 403'],
])('an error %s has the server and the status, and not the address of the file', async (_, agent, message) => {
  const url = 'https://mmg.whatsapp.net/v/secret.enc?oh=hash';
  for (const mock of [baileys.message, baileys.content])
    mock.mockImplementation(async () => {
      throw new Boom(`Failed to fetch stream from ${url}`, { statusCode: 403, data: { url } });
    });
  for (const read of [
    () => downloadMessageMedia(file(), reupload, limits, agent),
    () => downloadMediaContent({} as any, 'document', limits, agent),
  ]) {
    const error: any = await read().catch((failure) => failure);
    expect(error.message).toBe(message);
    expect(error.stack).toContain(message);
    expect(error.output.statusCode).toBe(403);
    expect(error.stack + JSON.stringify(error)).not.toMatch(/secret|hash/);
  }
});

it('reads the limit in megabytes, 200 without a valid one', () => {
  expect(mediaLimits().maxBytes).toBe(200 * 1024 * 1024);
  vi.stubEnv('MEDIA_MAX_MB', '5');
  expect(mediaLimits().maxBytes).toBe(5 * 1024 * 1024);
});

it('the service does not download a refused file a second time, nor makes a base64 nobody asked for', async () => {
  const service: any = Object.assign(Object.create(BaileysStartupService.prototype), {
    logger: { error: vi.fn(), verbose: vi.fn(), info: vi.fn() },
    client: { updateMediaMessage: reupload },
  });
  vi.stubEnv('MEDIA_MAX_MB', '1');
  const message = () => ({ ...file(2 * 1024 * 1024) });
  await expect(service.getBase64FromMediaMessage({ message: message() })).rejects.toBeDefined();
  expect(baileys.content).not.toHaveBeenCalled();

  baileys.message.mockImplementation(async () => Readable.from([Buffer.from('file')]));
  const small = { ...file(4) };
  expect(await service.getBase64FromMediaMessage({ message: small }, true)).toMatchObject({ base64: null });
  expect(await service.getBase64FromMediaMessage({ message: small })).toMatchObject({
    base64: Buffer.from('file').toString('base64'),
  });
});

it('a transcription refuses the same files', async () => {
  const send = vi.spyOn(axios, 'post').mockResolvedValue({ data: { text: '' } });
  const openai: any = Object.assign(Object.create(OpenaiService.prototype), {
    logger: { error: vi.fn() },
    configService: { get: () => 'en' },
    prismaRepository: {
      openaiSetting: { findFirst: async () => ({ openaiCredsId: 'c', speechToText: true }) },
      openaiCreds: { findFirst: async () => ({ apiKey: 'k' }) },
    },
  });
  vi.stubEnv('MEDIA_MAX_MB', '1');
  const instance = { instanceId: 'instance-id', client: { updateMediaMessage: reupload } };
  const audio = { key: { id: 'A' }, message: { audioMessage: { url: 'x', fileLength: 2 * 1024 * 1024 } } };
  await expect(openai.speechToText(audio, instance)).rejects.toBeInstanceOf(MediaRefusedError);
  expect(baileys.message).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('EvoAI gets the message without the image that is refused', async () => {
  const send = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
  const { stream } = endless(300 * 1024);
  baileys.message.mockResolvedValue(stream);
  vi.stubEnv('MEDIA_MAX_MB', '1');
  const evoai: any = Object.assign(Object.create(EvoaiService.prototype), {
    logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
    configService: { get: () => ({ URL: 'http://localhost' }) },
    withTranscriptions: async (text: string) => ({ text }),
    imageOf: (msg: any) => msg,
    textWithImage: (text: string) => text,
    tokenForBot: () => undefined,
    whileTyping: (_instance: any, _jid: string, ask: () => Promise<any>) => ask(),
  });
  const image = { key: { id: 'I' }, message: { imageMessage: { url: 'x', fileLength: 10 } } };
  const instance = { instanceName: 'i', client: { updateMediaMessage: reupload } };
  const bot = { agentUrl: 'http://bot.example.com', apiKey: 'k' };
  await evoai.sendMessageToBot(instance, { sessionId: 's' }, {}, bot, '2001@s.whatsapp.net', 'Ana', 'look', image);
  expect(stream.destroyed).toBe(true);
  expect((send.mock.calls[0][1] as any).params.message.parts).toEqual([{ type: 'text', text: 'look' }]);
});
