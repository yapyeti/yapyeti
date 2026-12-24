import { spawnSync } from 'node:child_process';

import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import sharp from 'sharp';

const hasFfmpeg = spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version']).status === 0;
const service: any = Object.assign(Object.create(BaileysStartupService.prototype), {
  logger: { verbose: vi.fn(), error: vi.fn() },
  configService: { get: () => ({}) },
});

/** One second of a 440 Hz tone, 16 bits, mono. */
function wav(rate = 16_000) {
  const samples = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++) samples.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]).toString('base64');
}

it.skipIf(!hasFfmpeg)('a voice note is converted to Opus in an Ogg file', async () => {
  const note: Buffer = await service.processAudio(wav());

  expect(note.toString('latin1', 0, 4)).toBe('OggS');
  expect(note.includes('OpusHead')).toBe(true);
  expect(note.length).toBeGreaterThan(2000);
});

it.skipIf(!hasFfmpeg)('an audio for the Cloud API is converted to MP4', async () => {
  const audio: Buffer = await service.processAudioMp4(wav());

  expect(audio.toString('latin1', 4, 8)).toBe('ftyp');
  expect(audio.length).toBeGreaterThan(2000);
});

it('a picture is converted to a sticker, and an animated one stays animated', async () => {
  const picture = await sharp({ create: { width: 64, height: 64, channels: 4, background: 'red' } }).png().toBuffer();
  const sticker = await service.convertToWebP(picture.toString('base64'));
  expect(await sharp(sticker).metadata()).toMatchObject({ format: 'webp', width: 64, height: 64 });

  const frames = await sharp(Buffer.concat([Buffer.alloc(32 * 32 * 3, 0), Buffer.alloc(32 * 32 * 3, 255)]), {
    raw: { width: 32, height: 64, channels: 3, pageHeight: 32 },
  })
    .webp({ loop: 0, delay: [100, 100] })
    .toBuffer();
  const animated = await service.convertToWebP(frames.toString('base64'));
  expect(await sharp(animated, { animated: true }).metadata()).toMatchObject({ format: 'webp', pages: 2 });
});
