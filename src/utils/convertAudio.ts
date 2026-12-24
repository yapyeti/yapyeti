import type { AudioConverter } from '@config/env.config';
import { publicHttpAgents } from '@utils/outboundAddress';
import axios, { type AxiosResponse } from 'axios';
import { spawn } from 'child_process';
import { isURL } from 'class-validator';
import type FormData from 'form-data';
import { Readable } from 'stream';

export const FFMPEG_PATH = process.env.FFMPEG_PATH || 'ffmpeg';

/** The audio itself cannot be converted. The message is for whoever sent it. */
export class InvalidAudioError extends Error {}

const positive = (value: string | undefined, fallback: number) => (Number(value) > 0 ? Number(value) : fallback);

/** What one conversion can take, with its download. */
export function audioLimits() {
  const totalMs = Math.ceil(positive(process.env.AUDIO_CONVERSION_TIMEOUT_SECONDS, 300) * 1000);
  return {
    maxBytes: positive(process.env.AUDIO_CONVERSION_MAX_MB, 200) * 1024 * 1024,
    idleMs: 30_000,
    signal: AbortSignal.timeout(Math.min(totalMs, 2 ** 31 - 1)),
  };
}
export type AudioLimits = ReturnType<typeof audioLimits>;

/**
 * Asks the converter of API_AUDIO_CONVERTER, with the limits of a conversion made here. Its address is of whoever runs
 * the server, so it can be an internal one.
 */
export async function postToConverter({ API_URL, API_KEY }: AudioConverter, form: FormData): Promise<AxiosResponse> {
  const { maxBytes, signal } = audioLimits();
  try {
    return await axios.post(API_URL, form, {
      headers: { ...form.getHeaders(), apikey: API_KEY },
      signal,
      // The audio comes in base64, inside a JSON.
      maxContentLength: Math.ceil((maxBytes * 4) / 3) + 1024 * 1024,
    });
  } catch (error) {
    if (error?.code === 'ERR_CANCELED') throw new Error('The audio converter did not answer in time');
    if (error?.message?.startsWith('maxContentLength')) {
      throw new Error('The answer of the audio converter is too large');
    }
    throw error;
  }
}

/** Opens an audio given as an address or in base64. `fresh` keeps the caches on the way from answering an old copy. */
export async function openAudio(audio: string, signal: AbortSignal, fresh = false): Promise<Readable> {
  if (!isURL(audio)) return Readable.from([Buffer.from(audio, 'base64')]);

  let address = audio;
  if (fresh) {
    const url = new URL(audio);
    url.searchParams.set('timestamp', Date.now().toString());
    address = url.toString();
  }

  try {
    return (await axios.get(address, { responseType: 'stream', signal, ...publicHttpAgents() })).data;
  } catch (error) {
    if (signal.aborted) throw new Error('The audio did not arrive in time');
    throw error;
  }
}

/** What a line written by ffmpeg means. */
function readLine(line: string) {
  // `cache` goes on without what it could not keep: the output is cut and ffmpeg still exits with 0.
  if (/^\[cache @ \w+\] (write|seek) in cache failed/.test(line)) return 'cache failed';
  if (/No space left|Permission denied|Read-only file system|create tempfile|Unknown encoder/i.test(line)) {
    return 'server problem';
  }
  if (/Output file is empty, nothing was encoded/.test(line)) return 'no sound';
}

/** Converts an audio with ffmpeg. It settles once ffmpeg has exited and its whole output has been read. */
export function convertAudio(
  source: Readable,
  inputOptions: string[],
  outputOptions: string[],
  { maxBytes, idleMs, signal }: AudioLimits,
): Promise<Buffer> {
  // Many recorders write the index of an M4A at its end, so ffmpeg has to be able to go back: that is what `cache` is
  // for. The list of protocols stops an audio that is really a playlist from opening files or other addresses.
  const input = ['-protocol_whitelist', 'cache,pipe', ...inputOptions, '-i', 'cache:pipe:0'];
  const converter = spawn(FFMPEG_PATH, ['-hide_banner', '-nostats', ...input, ...outputOptions, 'pipe:1']);
  let idle: NodeJS.Timeout;
  let stop: () => void;

  return new Promise<Buffer>((resolve, reject) => {
    converter.on('error', reject);

    stop = () => reject(new Error('the audio conversion took too long'));
    signal.addEventListener('abort', stop);
    if (signal.aborted) stop();

    const output: Buffer[] = [];
    converter.stdout.on('data', (chunk) => output.push(chunk));

    let log = '';
    const found = new Set<string>();
    const read = (line: string) => {
      // The lines it indents repeat the title and the other texts of the audio, which can say anything.
      if (/^\s/.test(line)) return;
      found.add(readLine(line));
      log = `${log}${line}\n`.slice(-4_000);
    };
    // `readline` would also break a line at a U+2028, and a title can carry one.
    let rest = '';
    converter.stderr.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop();
      lines.forEach(read);
    });

    converter.on('close', (code, killed) => {
      read(rest);
      const reason = `ffmpeg exited with ${code ?? killed}: ${log}`;
      if (killed || found.has('cache failed') || (code && found.has('server problem'))) {
        return reject(new Error(reason));
      }
      // ffmpeg also exits with 0 when it wrote the headers and no sound.
      if (code || found.has('no sound')) {
        return reject(
          new InvalidAudioError('The audio could not be converted: it is not a valid audio file', { cause: reason }),
        );
      }
      resolve(Buffer.concat(output));
    });

    // A download that stalls would keep the request waiting for ever.
    const waitForMore = () => {
      clearTimeout(idle);
      idle = setTimeout(() => reject(new Error(`the audio did not advance in ${idleMs} ms`)), idleMs);
    };
    waitForMore();

    // What ffmpeg reads is kept in the temporary folder until it ends.
    let bytes = 0;
    source.on('data', (chunk: Buffer) => {
      waitForMore();
      bytes += chunk.length;
      if (bytes > maxBytes) {
        const megabytes = maxBytes / 1024 / 1024;
        reject(new InvalidAudioError(`The audio could not be converted: it is larger than ${megabytes} MB`));
        source.destroy();
      }
    });
    source.on('end', () => clearTimeout(idle));
    source.on('error', reject);

    // ffmpeg stops reading when the audio is not valid; its exit code already says so.
    converter.stdin.on('error', () => undefined);
    source.pipe(converter.stdin);
  }).finally(() => {
    clearTimeout(idle);
    signal.removeEventListener('abort', stop);
    source.destroy();
    // While it waits for its input, ffmpeg ignores a polite signal.
    converter.kill('SIGKILL');
  });
}
