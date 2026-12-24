import { promises as fs } from 'fs';
import { join } from 'path';

import { pcmDurationMs, WAV_HEADER_BYTES, wavHeader } from './wav';

const DAY_MS = 24 * 3_600_000;
const RECORDING_NAME = /^[A-Za-z0-9_-]{1,64}(\.\d+)?\.wav$/;

interface RecordingFile {
  path: string;
  bytes: number;
  modifiedAt: number;
}

const missing = (error: NodeJS.ErrnoException) => error.code === 'ENOENT';

/** The recordings on disk: one folder per instance, and nothing outside it is ever read or deleted. */
export class RecordingStore {
  constructor(private readonly root: string) {}

  /**
   * Path for a new recording. The caller chooses the id of an incoming call and can repeat it, and the history keeps the
   * name of the file after it is deleted: no name is ever used again.
   */
  async newFile(instanceId: string, callId: string): Promise<string> {
    const folder = this.folder(instanceId);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(folder)).isDirectory()) throw new Error('The folder of the recordings is a link');
    return join(folder, `${callId}.${Date.now()}.wav`);
  }

  /**
   * A finished recording, or nothing if there is none. Without `file`, the last one of that id. A process that was
   * killed leaves the header without its length.
   */
  async read(instanceId: string, callId: string, file?: string) {
    const path = file ?? (await this.latest(instanceId, callId));
    if (!path) return undefined;
    const wav = await fs.readFile(path).catch((error) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (!wav || wav.length < WAV_HEADER_BYTES) return undefined;
    const bytes = wav.length - WAV_HEADER_BYTES;
    wavHeader(bytes).copy(wav);
    return { wav, durationMs: pcmDurationMs(bytes) };
  }

  private async latest(instanceId: string, callId: string): Promise<string | undefined> {
    const files = await this.list(instanceId, callId);
    return files.sort((a, b) => b.modifiedAt - a.modifiedAt)[0]?.path;
  }

  /** The recordings of an instance, or only those of one call id. */
  async list(instanceId: string, callId?: string): Promise<RecordingFile[]> {
    const folder = this.folder(instanceId);
    const names = await this.entries(folder);
    const files = await Promise.all(
      names
        .filter((entry) => entry.isFile() && RECORDING_NAME.test(entry.name))
        .filter(({ name }) => callId === undefined || name.split('.')[0] === callId)
        .map(async ({ name }) => {
          const path = join(folder, name);
          const file = await fs.lstat(path).catch((error) => {
            if (missing(error)) return undefined;
            throw error;
          });
          return file && { path, bytes: file.size, modifiedAt: file.mtimeMs };
        }),
    );
    // Without those deleted meanwhile.
    return files.filter(Boolean);
  }

  /** One recording by the name of its file, with the bytes of its voice. */
  async find(instanceId: string, name: string): Promise<{ path: string; bytes: number } | undefined> {
    const folder = this.folder(instanceId);
    if (!RECORDING_NAME.test(name)) return undefined;
    const path = join(folder, name);
    try {
      if (!(await fs.lstat(folder)).isDirectory()) return undefined;
      const file = await fs.lstat(path);
      const bytes = file.size - WAV_HEADER_BYTES;
      return file.isFile() && bytes >= 0 ? { path, bytes } : undefined;
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  /** Deletes the recordings of the instance that ended more than `days` ago. Returns how many. */
  async removeOlderThan(instanceId: string, days: number): Promise<number> {
    const limit = Date.now() - days * DAY_MS;
    const old = (await this.list(instanceId)).filter(({ modifiedAt }) => modifiedAt < limit);
    for (const { path } of old) await fs.rm(path, { force: true });
    return old.length;
  }

  async removeInstance(instanceId: string): Promise<void> {
    const folder = this.folder(instanceId);
    const linked = await fs.lstat(folder).then(
      (entry) => entry.isSymbolicLink(),
      (error) => {
        if (missing(error)) return false;
        throw error;
      },
    );
    // Deleting the link would leave the recordings where it points.
    if (linked) throw new Error(`${folder} is a link: delete it and what it points to`);
    await fs.rm(folder, { recursive: true, force: true });
  }

  /** Folders that belong to none of these instances. */
  async strayFolders(instanceIds: string[]): Promise<number> {
    const known = new Set(instanceIds.map((id) => this.folder(id)));
    // The root can be a link to another disk. The folders of the instances cannot.
    const root = await fs.realpath(this.root).catch(() => this.root);
    const folders = (await this.entries(root)).filter((entry) => entry.isDirectory());
    return folders.filter(({ name }) => !known.has(join(this.root, name))).length;
  }

  private folder(instanceId: string): string {
    const name = instanceId?.replace(/[^A-Za-z0-9_-]/g, '_');
    if (!name) throw new Error('A recording needs the id of its instance');
    return join(this.root, name);
  }

  /** Nothing for a folder that does not exist or is a link to somewhere else. */
  private async entries(folder: string) {
    try {
      if (!(await fs.lstat(folder)).isDirectory()) return [];
      return await fs.readdir(folder, { withFileTypes: true });
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }
}

interface RetentionOptions {
  dir: string;
  /** Days to keep a recording. 0 keeps them until their instance is deleted. */
  days: number;
  instanceIds: () => Promise<string[]>;
  logger: { info(value: unknown): void; warn(value: unknown): void };
}

async function sweep({ dir, days, instanceIds, logger }: RetentionOptions): Promise<void> {
  const store = new RecordingStore(dir);
  let deleted = 0;
  for (const id of await instanceIds()) {
    try {
      deleted += await store.removeOlderThan(id, days);
    } catch (error) {
      logger.warn(`Call recordings of instance ${id} could not be cleaned up: ${error.message}`);
    }
  }
  if (deleted) logger.info(`Call recordings: ${deleted} deleted, older than ${days} days`);
}

/** What is on disk and what will happen to it, so nobody finds out when it is gone or the disk is full. */
async function report({ dir, days, instanceIds, logger }: RetentionOptions): Promise<void> {
  const store = new RecordingStore(dir);
  const ids = await instanceIds();
  let count = 0;
  let bytes = 0;
  for (const id of ids) {
    try {
      for (const file of await store.list(id)) {
        count++;
        bytes += file.bytes;
      }
    } catch (error) {
      logger.warn(`Call recordings of instance ${id} could not be read: ${error.message}`);
    }
  }
  const stray = await store.strayFolders(ids);
  if (count) {
    const policy = days
      ? `they are deleted after ${days} days`
      : 'none is deleted until its instance is: set VOIP_RECORDING_RETENTION_DAYS to limit how long they are kept';
    logger.info(`Call recordings: ${count} on disk (${Math.ceil(bytes / 1e6)} MB), ${policy}`);
  }
  if (stray) logger.warn(`Call recordings: ${stray} folders are not from instances of this server, left as they are`);
}

/** Reports the recordings on disk and, if there is a limit, applies it now and every day. */
export async function startRecordingRetention(options: RetentionOptions): Promise<void> {
  const run = (task: (options: RetentionOptions) => Promise<void>) =>
    task(options).catch((error) => options.logger.warn(`Call recordings could not be checked: ${error.message}`));
  await run(report);
  if (!options.days) return;
  await run(sweep);
  setInterval(() => void run(sweep), DAY_MS).unref();
}
