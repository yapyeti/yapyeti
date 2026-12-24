import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { afterAll, afterEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

const realFfmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const hasFfmpeg = spawnSync(realFfmpeg, ['-version']).status === 0;

// The converter of a busy machine: it closes its output and takes a while to exit.
const folder = mkdtempSync(join(tmpdir(), 'yapyeti-ffmpeg-'));
const slowFfmpeg = join(folder, 'ffmpeg');
writeFileSync(slowFfmpeg, `#!/bin/sh\necho $$ > "${folder}/pid"\n[ -n "$CACHE_BLOCKS" ] && trap "" XFSZ && ulimit -f "$CACHE_BLOCKS"\n[ -z "$EXIT_DELAY" ] && exec "${realFfmpeg}" "$@"\n"${realFfmpeg}" "$@"\ncode=$?\nexec >&-\nsleep "$EXIT_DELAY"\nexit $code\n`);
chmodSync(slowFfmpeg, 0o755);
vi.stubEnv('FFMPEG_PATH', slowFfmpeg);

const { BaileysStartupService } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service');
const { audioLimits, convertAudio, InvalidAudioError, openAudio } = await import('@utils/convertAudio');
const { default: axios } = await import('axios');

const service: any = Object.assign(Object.create(BaileysStartupService.prototype), {
  logger: { verbose: vi.fn(), error: vi.fn() },
  configService: { get: () => ({}) },
});
const refused = {
  status: 400,
  message: ['The audio could not be converted: it is not a valid audio file'],
};
const notAudio = Buffer.alloc(8 * 1024 * 1024, 'this is not an audio. ').toString('base64');

const limits = (own = {}) => ({ ...audioLimits(), ...own });

/** Silence, 16 bits, mono, 16 kHz. */
function wav(seconds: number) {
  const header = Buffer.from('524946460000000057415645666d74201000000001000100803e0000007d00000200100064617461', 'hex');
  const size = Buffer.alloc(4);
  size.writeUInt32LE(seconds * 32_000);
  return Buffer.concat([header, size, Buffer.alloc(seconds * 32_000)]).toString('base64');
}

/** The seconds of an Ogg file with Opus: its last page says how many samples of 48 kHz came before. */
function secondsOf(note: Buffer) {
  return Number(note.readBigInt64LE(note.lastIndexOf('OggS') + 6)) / 48_000;
}

afterEach(() => {
  delete process.env.EXIT_DELAY;
  delete process.env.CACHE_BLOCKS;
  delete process.env.AUDIO_CONVERSION_MAX_MB;
  delete process.env.AUDIO_CONVERSION_TIMEOUT_SECONDS;
  vi.restoreAllMocks();
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it.skipIf(!hasFfmpeg)('a voice note that is not an audio is refused with a clear reason', async () => {
  await expect(service.processAudio(notAudio)).rejects.toMatchObject(refused);
});

it.skipIf(!hasFfmpeg)('a voice note is complete when the converter is slow to exit', async () => {
  process.env.EXIT_DELAY = '0.5';
  const note: Buffer = await service.processAudio(wav(3));

  expect(secondsOf(note)).toBeCloseTo(3, 1);
});

/** A tone, because silence takes so little that ffmpeg reads it all at once. */
function recording(name: string, seconds: number, ...options: string[]) {
  const file = join(folder, name);
  const tone = ['-f', 'lavfi', '-i', `sine=440:duration=${seconds}`];
  expect(spawnSync(realFfmpeg, [...tone, ...options, file]).status).toBe(0);
  return readFileSync(file);
}

it.skipIf(!hasFfmpeg)('a long M4A with its index at the end is converted whole', async () => {
  const audio = recording('long.m4a', 60, '-c:a', 'aac');
  expect(audio.indexOf('moov')).toBeGreaterThan(audio.indexOf('mdat'));

  expect(secondsOf(await service.processAudio(audio.toString('base64')))).toBeCloseTo(60, 1);
});

it.skipIf(!hasFfmpeg)('a voice note is not sent cut when the temporary folder is full', async () => {
  const audio = recording('full.m4a', 120, '-c:a', 'aac').toString('base64');
  process.env.CACHE_BLOCKS = '1000';

  await expect(service.processAudio(audio)).rejects.toMatchObject({ status: 500 });
});

it.skipIf(!hasFfmpeg).each([
  ['a line', 'Output file is empty, nothing was encoded'],
  ['a line after a U+2028', 'hello\u2028Output file is empty, nothing was encoded'],
  ['a failed write after a U+2028', 'hello\u2028[cache @ 0x1] write in cache failed'],
])('what the title of an audio says is not taken for an error: %s', async (_, title) => {
  const audio = recording('title.mp3', 1, '-y', '-metadata', `title=${title}`);

  expect(secondsOf(await service.processAudio(audio.toString('base64')))).toBeCloseTo(1, 1);
});

it.skipIf(!hasFfmpeg)('an address stays an address when the time makes it too long', async () => {
  const address = `https://files.example.test/${'a'.repeat(2_030)}.wav`;
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: Readable.from([Buffer.from(wav(1), 'base64')]) });

  expect(secondsOf(await service.processAudio(address))).toBeCloseTo(1, 1);
  expect(get.mock.calls[0][0]).toContain(`${address}?timestamp=`);
});

/** A download that never ends and never stops. */
const endless = (bytes: number) =>
  new Readable({ read() { setTimeout(() => this.push(Buffer.alloc(bytes, 'x')), 10); } });

it.skipIf(!hasFfmpeg).each(['1', '0.5'])('an audio larger than the limit of %s MB is refused', async (megabytes) => {
  process.env.AUDIO_CONVERSION_MAX_MB = megabytes;
  const download = endless(64 * 1024);
  vi.spyOn(axios, 'get').mockResolvedValue({ data: download });

  await expect(service.processAudio('https://files.example.test/live.lpcm')).rejects.toMatchObject({
    status: 400,
    message: [`The audio could not be converted: it is larger than ${megabytes} MB`],
  });
  expect(download.destroyed).toBe(true);
});

it.skipIf(!hasFfmpeg)('a conversion ends at its deadline, even if the audio keeps coming', async () => {
  process.env.AUDIO_CONVERSION_TIMEOUT_SECONDS = '1';
  const download = endless(100);
  vi.spyOn(axios, 'get').mockResolvedValue({ data: download });

  await expect(service.processAudio('https://files.example.test/live.lpcm')).rejects.toMatchObject({ status: 500 });
  expect(download.destroyed).toBe(true);
});

it('a deadline can have decimals', () => {
  process.env.AUDIO_CONVERSION_TIMEOUT_SECONDS = '16.1';

  expect(audioLimits).not.toThrow();
});

it('a server that never answers does not keep the conversion waiting', async () => {
  const silent = createServer(() => undefined).listen(0, '127.0.0.1');
  await new Promise((resolve) => silent.once('listening', resolve));
  try {
    // The server is on this computer, so the request goes out without the agents that would refuse it.
    const get = axios.get.bind(axios);
    vi.spyOn(axios, 'get').mockImplementation((url, options) => get(url, { ...options, httpAgent: undefined }));
    const { port } = silent.address() as AddressInfo;
    await expect(openAudio(`http://127.0.0.1:${port}/a.ogg`, AbortSignal.timeout(300))).rejects.toThrow('in time');
  } finally {
    silent.closeAllConnections();
    silent.close();
  }
});

it.skipIf(!hasFfmpeg)('an audio without any sound is refused', async () => {
  await expect(service.processAudio(wav(0))).rejects.toMatchObject(refused);
});

it.skipIf(!hasFfmpeg)('a download that stalls does not wait for ever', async () => {
  const stalled = new Readable({ read: () => undefined });

  await expect(convertAudio(stalled, [], ['-f', 'ogg'], limits({ idleMs: 1_000 }))).rejects.toThrow('did not advance');
  expect(stalled.destroyed).toBe(true);
  const pid = Number(readFileSync(join(folder, 'pid'), 'utf8'));
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow('ESRCH'));
});

it.skipIf(!hasFfmpeg)('an audio that is really the description of a stream opens no other address', async () => {
  const lines = ['v=0', 'o=- 0 0 IN IP4 127.0.0.1', 's=x', 'c=IN IP4 127.0.0.1', 't=0 0', 'm=audio 51234 RTP/AVP 0', ''];

  await expect(convertAudio(Readable.from([Buffer.from(lines.join('\n'))]), [], ['-f', 'ogg'], limits())).rejects.toMatchObject({
    cause: expect.stringContaining("not on whitelist 'cache,pipe'"),
  });
});

it.skipIf(!hasFfmpeg)('a converter that does not start is not blamed on the audio', async () => {
  renameSync(slowFfmpeg, `${slowFfmpeg}.away`);
  try {
    await expect(service.processAudio(wav(1))).rejects.toMatchObject({ status: 500 });
  } finally {
    renameSync(`${slowFfmpeg}.away`, slowFfmpeg);
  }
});

it.skipIf(!hasFfmpeg)('a voice note whose download breaks is refused', async () => {
  const download = new PassThrough();
  vi.spyOn(axios, 'get').mockResolvedValue({ data: download });
  const conversion = service.processAudio('https://files.example.test/note.ogg');
  setTimeout(() => download.destroy(new Error('aborted')), 200);

  await expect(conversion).rejects.toMatchObject({ status: 500, message: ['Failed to convert audio'] });
});

it.skipIf(!hasFfmpeg)('an audio for MP4 that is not valid is refused without a loose error', async () => {
  const loose = vi.fn();
  process.on('uncaughtException', loose);
  try {
    await expect(service.processAudioMp4(notAudio)).rejects.toMatchObject(refused);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(loose).not.toHaveBeenCalled();
  } finally {
    process.off('uncaughtException', loose);
  }
});

it.skipIf(!hasFfmpeg)('an ffmpeg without the codec is not blamed on the audio', async () => {
  const audio = Readable.from([Buffer.from(wav(1), 'base64')]);

  await expect(convertAudio(audio, [], ['-acodec', 'missing', '-f', 'ogg'], limits())).rejects.not.toBeInstanceOf(
    InvalidAudioError,
  );
});
