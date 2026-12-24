import { BadRequestException } from '@exceptions';
import { spawn } from 'child_process';
import { PassThrough, Readable } from 'stream';

import { CALL_SAMPLE_RATE } from './wav';

/** Largest audio clip accepted to play into a call (decoded bytes). */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

// Whitespace is removed before this test: with line breaks allowed inside the pattern, a crafted string
// made the check quadratic and could block the event loop for hours.
const BASE64_BODY = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Turns a base64 clip (optionally a `data:<mime>;base64,` URI) into bytes. Only inline audio is
 * accepted: a URL or a path would let a caller make the server fetch or read anything.
 */
export function decodeAudioBase64(input: string, maxBytes = MAX_AUDIO_BYTES): Buffer {
  if (typeof input !== 'string' || !input.trim()) throw new BadRequestException('audio must be a base64 string');
  const body = input
    .trim()
    .replace(/^data:[\w.+-]+\/[\w.+-]+(?:;[\w.+-]+=[\w.+-]+)*;base64,/, '')
    .replace(/[\r\n\t ]/g, '');
  if (!BASE64_BODY.test(body)) throw new BadRequestException('audio must be base64, not a URL or a path');
  // Checked on the encoded length first so an oversized body is never decoded.
  if (Math.floor((body.length * 3) / 4) > maxBytes + 3) throw new BadRequestException('audio is too large');
  const bytes = Buffer.from(body, 'base64');
  if (!bytes.length) throw new BadRequestException('audio is empty');
  if (bytes.length > maxBytes) throw new BadRequestException('audio is too large');
  return bytes;
}

/** FFmpeg arguments that decode stdin to call PCM and may not open anything but the pipes. */
export function ffmpegPcmArgs(): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    // A playlist or concat file inside the clip could otherwise make FFmpeg read local files or URLs.
    '-protocol_whitelist',
    'pipe',
    '-i',
    'pipe:0',
    '-f',
    's16le',
    '-ar',
    String(CALL_SAMPLE_RATE),
    '-ac',
    '1',
    'pipe:1',
  ];
}

/**
 * Decodes any clip FFmpeg understands to s16le, mono, 16 kHz PCM. The call plays the output in real time,
 * so FFmpeg is only killed after `idleMs` without producing anything, not after a fixed total time.
 */
export function transcodeToPcm(bytes: Buffer, ffmpegPath: string, idleMs = 30_000): Readable {
  const ffmpeg = spawn(ffmpegPath, ffmpegPcmArgs(), { stdio: ['pipe', 'pipe', 'pipe'] });
  const output = new PassThrough();
  let stderr = '';
  let timer: NodeJS.Timeout;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ffmpeg.kill('SIGKILL'), idleMs);
    timer.unref?.();
  };
  arm();
  ffmpeg.stdout.on('data', arm);
  ffmpeg.stderr.on('data', (chunk: Buffer) => {
    if (stderr.length < 2_000) stderr += chunk.toString();
  });
  ffmpeg.stdout.pipe(output, { end: false });
  ffmpeg.once('close', (code, signal) => {
    clearTimeout(timer);
    if (code === 0) output.end();
    else
      output.destroy(
        new Error(`ffmpeg exited with ${code ?? signal}${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`),
      );
  });
  ffmpeg.once('error', (error) => {
    clearTimeout(timer);
    output.destroy(error);
  });
  ffmpeg.stdin.on('error', () => undefined);
  ffmpeg.stdin.end(bytes);
  output.once('close', () => {
    if (ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL');
  });
  return output;
}
