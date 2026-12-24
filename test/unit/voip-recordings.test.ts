import fs, { existsSync, mkdirSync, mkdtempSync, promises, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { CallSlots } from '@api/integrations/channel/whatsapp/voip/call-limits';
import { RecordingStore, startRecordingRetention } from '@api/integrations/channel/whatsapp/voip/recording-store';
import { VoipCallService, type VoipServiceOptions } from '@api/integrations/channel/whatsapp/voip/voip.service';
import { WAV_HEADER_BYTES, WavFileWriter, wavHeader } from '@api/integrations/channel/whatsapp/voip/wav';
import { onStopSignal } from '@config/shutdown.config';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService } from '@config/env.config';
import { EventEmitter2 } from 'eventemitter2';
import { CALL_ID, caught, FakeCall, FakeManager, recordingOf } from '../fixtures/voip-fakes';

const JID = '34600000000@s.whatsapp.net';
const SECOND = Buffer.alloc(32_000, 1);
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

let dir: string;
const inFolder = (id: string, name = '') => join(dir, id, name);
const service = (options: Partial<VoipServiceOptions> = {}) =>
  new VoipCallService({
    enabled: true,
    recordingsDir: dir,
    maxCallSeconds: 300,
    ffmpegPath: 'ffmpeg',
    instanceId: () => 'instance-1',
    loadBackend: async () =>
      ({ createCallManager: () => manager, createAudioPlayer: () => ({ play: vi.fn(), stop: vi.fn() }) }) as any,
    emit: vi.fn(),
    logger,
    callSlots: new CallSlots(),
    ...options,
  });
let manager: FakeManager;

async function attached(options: Partial<VoipServiceOptions> = {}) {
  const voip = service(options);
  voip.setSettings({ limits: { allowedDestinations: ['*'] } });
  voip.attach({});
  await vi.waitFor(() => expect(voip.connected).toBe(true));
  return voip;
}

/** A call that is being recorded, with one second of voice so far. */
async function recorded(voip: VoipCallService): Promise<FakeCall> {
  await voip.place(JID, { record: true });
  const call = manager.placed.at(-1);
  call.move('active');
  call.receiverStream.write(SECOND);
  return call;
}

/** Writes a recording as an earlier process left it, `days` ago. */
function saved(id: string, name: string, days = 0, header = SECOND.length) {
  mkdirSync(inFolder(id), { recursive: true });
  writeFileSync(inFolder(id, name), Buffer.concat([wavHeader(header), SECOND]));
  const at = Date.now() / 1000 - days * 86_400;
  utimesSync(inFolder(id, name), at, at);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'voip-recordings-'));
  manager = new FakeManager();
  vi.clearAllMocks();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('call recordings', () => {
  it('outlive sixty missed calls, and a restart', async () => {
    const voip = await attached();
    const call = await recorded(voip);
    call.move('ended', { by: 'peer' });
    await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ recording: { available: true } }));
    for (let i = 0; i < 60; i++) {
      manager.emit('incoming', { id: `MISSED${i}`, from: JID, isGroup: false });
      manager.emit('missed', `MISSED${i}`, 'remote', { from: JID });
    }
    expect(await caught(() => voip.status(CALL_ID))).toMatchObject({ status: 404 });
    for (const later of [voip, service()]) {
      const { base64, durationMs } = await later.recording(CALL_ID);
      expect(Buffer.from(base64, 'base64').subarray(WAV_HEADER_BYTES)).toEqual(SECOND);
      expect(durationMs).toBe(1_000);
    }
  });

  it('are not overwritten by a later call with the same id, which the caller chooses', async () => {
    saved('instance-1', `${CALL_ID}.wav`);
    const voip = await attached();
    const call = await recorded(voip);
    call.receiverStream.write(SECOND);
    call.move('ended', { by: 'peer' });
    await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ recording: { available: true } }));
    expect((await voip.recording(CALL_ID)).durationMs).toBe(2_000);
    expect(readdirSync(inFolder('instance-1'))).toHaveLength(2);
    // After a restart, the last one of that id.
    expect((await service().recording(CALL_ID)).durationMs).toBe(2_000);
  });

  it('are never the ones of an older call with the same id', async () => {
    saved('instance-1', `${CALL_ID}.wav`);
    const voip = await attached();
    await voip.place(JID);
    expect(await caught(() => voip.recording(CALL_ID))).toMatchObject({ status: 404 });
  });

  it('keep what was written when the disk fails', async () => {
    const voip = await attached();
    const call = await recorded(voip);
    const writer = () => (voip as any).entries.get(CALL_ID).writer;
    // On the disk, not only on its way there.
    const path = () => recordingOf(inFolder('instance-1'));
    await vi.waitFor(() => expect(statSync(path()).size).toBe(WAV_HEADER_BYTES + SECOND.length));
    expect(await caught(() => voip.recording(CALL_ID))).toMatchObject({ status: 400 });
    writer().file.destroy(Object.assign(new Error(`ENOSPC: no space left, write '${dir}'`), { code: 'ENOSPC' }));
    call.move('ended', { by: 'peer' });
    await vi.waitFor(async () => expect((await voip.recording(CALL_ID)).durationMs).toBe(1_000));
    const recording = { available: true, partial: true, bytes: SECOND.length, durationMs: 1_000 };
    await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ recording, error: 'recording failed: ENOSPC' }));
  });

  it.each([
    ['more voice', (writer: WavFileWriter) => writer.write(SECOND)],
    ['the end of the call', (writer: WavFileWriter) => writer.end()],
  ])('say why the disk failed, although %s comes before its error', async (_name, next) => {
    const writer = new WavFileWriter(join(dir, 'full.wav'));
    const finished = vi.fn();
    writer.on('finish', finished);
    const failed = new Promise((resolve) => writer.once('error', resolve));
    await new Promise<void>((resolve) => writer.write(SECOND, () => resolve()));
    // The file only reports its error once closed, and closing it takes a while.
    const { close } = fs;
    const slow = vi.spyOn(fs, 'close').mockImplementation((fd, done) => void setTimeout(() => close(fd, done), 100));
    (writer as any).file.destroy(Object.assign(new Error('no space left'), { code: 'ENOSPC' }));
    next(writer);
    expect(await failed.finally(() => slow.mockRestore())).toMatchObject({ code: 'ENOSPC' });
    expect(finished).not.toHaveBeenCalled();
  });

  it('say why the disk failed in the middle of a write', async () => {
    const writer = new WavFileWriter(join(dir, 'full.wav'));
    const failed = new Promise((resolve) => writer.once('error', resolve));
    await new Promise<void>((resolve) => writer.write(SECOND, () => resolve()));
    const write = fs.write as (...args: unknown[]) => void;
    const slow = vi.spyOn(fs, 'write').mockImplementation(((...args: unknown[]) => void setTimeout(() => write(...args), 50)) as any);
    writer.write(SECOND);
    (writer as any).file.destroy(Object.assign(new Error('no space left'), { code: 'ENOSPC' }));
    expect(await failed.finally(() => slow.mockRestore())).toMatchObject({ code: 'ENOSPC' });
  });

  it('answer only with the code when the disk cannot be read', async () => {
    saved('instance-1', `${CALL_ID}.wav`);
    const path = inFolder('instance-1', `${CALL_ID}.wav`);
    const failure = Object.assign(new Error(`EIO: i/o error, open '${path}'`), { code: 'EIO' });
    const readFile = vi.spyOn(promises, 'readFile').mockRejectedValueOnce(failure);
    const error = await caught(() => service().recording(CALL_ID)).finally(() => readFile.mockRestore());
    expect(error).toMatchObject({ status: 500, message: [`The recording of ${CALL_ID} could not be read: EIO`] });
    expect(JSON.stringify(error)).not.toContain(dir);
    expect(logger.error.mock.calls.join()).toContain(path);
  });

  it('never go through a link to another folder', async () => {
    saved('elsewhere', `${CALL_ID}.wav`);
    symlinkSync(inFolder('elsewhere'), join(dir, 'instance-1'));
    expect(await caught(() => service().recording(CALL_ID))).toMatchObject({ status: 404 });
    const voip = await attached();
    await recorded(voip);
    await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ error: expect.stringContaining('link') }));
    expect(readdirSync(inFolder('elsewhere'))).toEqual([`${CALL_ID}.wav`]);
  });

  it('can be heard even if the process was killed before writing their length', async () => {
    saved('instance-1', 'KILLED.wav', 0, 0);
    const { base64, durationMs } = await service().recording('KILLED');
    expect(durationMs).toBe(1_000);
    expect(Buffer.from(base64, 'base64').readUInt32LE(40)).toBe(SECOND.length);
    expect(await caught(() => service().recording('NEVER'))).toMatchObject({ status: 404 });
  });

  it('are all deleted with their instance, also the one in progress, and no others', async () => {
    saved('instance-1', 'OLD.wav');
    saved('instance-2', 'OTHER.wav');
    const voip = await attached();
    await recorded(voip);
    await vi.waitFor(() => expect(readdirSync(inFolder('instance-1'))).toHaveLength(2));

    const none = { deleteMany: vi.fn(), delete: vi.fn() };
    const prisma = new Proxy({} as any, {
      get: (_target, name) => (name === 'instance' ? { ...none, findFirst: async () => ({ id: 'instance-1' }) } : none),
    });
    const config = new ConfigService();
    const get = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation((key: any) =>
      key === 'VOIP' ? { ...(get(key) as any), RECORDINGS_DIR: dir } : key === 'CHATWOOT' ? { ENABLED: false } : (get(key) as any),
    );
    const monitor = new WAMonitoringService(new EventEmitter2(), config, prisma, {} as any, {} as any, {} as any, {} as any);
    monitor.waInstances.gone = { voip };
    const remove = vi.spyOn(RecordingStore.prototype, 'removeInstance').mockRejectedValueOnce(new Error('EACCES'));
    expect((await caught(() => monitor.cleaningStoreData('gone'))).message).toContain('EACCES');
    // Still there, or nobody could ask again for its recordings to be deleted.
    expect(none.delete).not.toHaveBeenCalled();
    remove.mockRestore();
    await monitor.cleaningStoreData('gone');

    expect(existsSync(inFolder('instance-1'))).toBe(false);
    expect(readdirSync(inFolder('instance-2'))).toEqual(['OTHER.wav']);
    expect(none.delete).toHaveBeenCalled();
    voip.attach({});
    expect(voip.connected).toBe(false);
  });
});

describe('a stop signal during a call', () => {
  it('hangs up and leaves a recording that can be heard, even if the engine does not answer', async () => {
    const voip = await attached();
    const call = await recorded(voip);
    // The engine is stuck: it neither hangs up nor ends the voice of the call.
    manager.destroy.mockImplementation(() => new Promise(() => undefined));
    await vi.waitFor(() => expect(readdirSync(inFolder('instance-1'))).toHaveLength(1));
    call.receiverStream.write(SECOND);

    const handlers = new Map<string, () => Promise<void>>();
    vi.spyOn(process, 'on').mockImplementation(((signal: string, handler: any) => handlers.set(signal, handler)) as any);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
    const server = { close: vi.fn() };
    const monitor = { waInstances: { one: { voip }, cloud: {} } };
    const start = Date.now();
    try {
      onStopSignal(server as any, () => WAMonitoringService.prototype.endCalls.call(monitor));
      await handlers.get('SIGTERM')();
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    } finally {
      vi.restoreAllMocks();
    }
    expect(Date.now() - start).toBeLessThan(9_000);

    const wav = readFileSync(recordingOf(inFolder('instance-1')));
    expect(wav.readUInt32LE(40)).toBe(2 * SECOND.length);
    expect(wav.length).toBe(WAV_HEADER_BYTES + 2 * SECOND.length);
    expect(voip.status(CALL_ID)).toMatchObject({ status: 'ended', recording: { durationMs: 2_000 } });
    expect(await caught(() => voip.place(JID))).toMatchObject({ status: 400 });
  }, 15_000);
});

describe('closing the service', () => {
  it.each(['shift', 'pop'] as const)('waits for the end notice and for a call being placed, in any order: %s', async (next) => {
    const waiting: (() => void)[] = [];
    const slow = <T>(value?: T) => new Promise<T>((resolve) => waiting.push(() => resolve(value)));
    const voip = await attached({ emit: (event) => (event === 'voip.ended' ? slow<void>() : undefined) });
    await voip.place(JID);
    manager.place.mockImplementationOnce(() => slow<any>().then(() => Promise.reject(new Error('CallManager was destroyed'))));
    voip.setSettings({ limits: { allowedDestinations: ['*'], maxConcurrentCalls: 2 } });
    const placing = caught(() => voip.place(JID));
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    let closed = false;
    const closing = voip.close().then(() => (closed = true));
    for (let i = 0; i < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(closed).toBe(false);
      waiting[next]()();
    }
    await closing;
    expect((await placing).message).toBe('CallManager was destroyed');
  });
});

describe('how long recordings are kept', () => {
  const start = (days: number, ids = ['instance-1']) =>
    startRecordingRetention({ dir, days, instanceIds: async () => ids, logger });

  it('deletes nothing by age unless it is set up, and says so', async () => {
    saved('instance-1', 'OLD.wav', 900);
    await start(0);
    expect(existsSync(inFolder('instance-1', 'OLD.wav'))).toBe(true);
    expect(logger.info.mock.calls.join()).toMatch(/1 on disk .*none is deleted.*VOIP_RECORDING_RETENTION_DAYS/);
  });

  it('deletes only the old recordings of the instances that exist', async () => {
    saved('instance-1', 'OLD.wav', 31);
    saved('instance-1', `${CALL_ID}.1700000000000.wav`, 31);
    saved('instance-1', 'NEW.wav', 29);
    saved('instance-1', 'notes.txt', 31);
    saved('removed-long-ago', 'OLD.wav', 31);
    saved('elsewhere', 'OLD.wav', 31);
    symlinkSync(inFolder('elsewhere'), inFolder('linked'));
    symlinkSync(inFolder('elsewhere', 'OLD.wav'), inFolder('instance-1', 'LINK.wav'));
    await start(30, ['instance-1', 'linked', '../elsewhere', 'never-recorded']);
    expect(readdirSync(inFolder('instance-1')).sort()).toEqual(['LINK.wav', 'NEW.wav', 'notes.txt']);
    expect(existsSync(inFolder('elsewhere', 'OLD.wav'))).toBe(true);
    expect(existsSync(inFolder('removed-long-ago', 'OLD.wav'))).toBe(true);
    expect(logger.info.mock.calls.join()).toContain('2 deleted, older than 30 days');
    expect(logger.warn.mock.calls.join()).toContain('folders are not from instances of this server');
  });

  it('reports the others when a folder cannot be read', async () => {
    saved('instance-1', 'OLD.wav');
    saved('broken', 'OLD.wav');
    const { list } = RecordingStore.prototype;
    const spy = vi.spyOn(RecordingStore.prototype, 'list').mockImplementation(function (this: RecordingStore, id, callId) {
      return id === 'broken' ? Promise.reject(new Error('EACCES')) : list.call(this, id, callId);
    });
    await start(0, ['broken', 'instance-1']).finally(() => spy.mockRestore());
    expect(logger.info.mock.calls.join()).toMatch(/1 on disk/);
    expect(logger.warn.mock.calls.join()).toMatch(/broken.*EACCES/);
  });

  it('does not take a link for a deleted folder, and looks inside a linked root', async () => {
    saved('elsewhere', 'OLD.wav');
    symlinkSync(inFolder('elsewhere'), join(dir, 'instance-1'));
    expect((await caught(() => new RecordingStore(dir).removeInstance('instance-1'))).message).toContain('is a link');
    const root = mkdtempSync(join(tmpdir(), 'voip-root-'));
    try {
      symlinkSync(dir, join(root, 'recordings'));
      expect(await new RecordingStore(join(root, 'recordings')).strayFolders([])).toBe(1);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it('never works on the folder of all the instances', async () => {
    saved('instance-1', 'OLD.wav', 31);
    const store = new RecordingStore(dir);
    expect(await caught(() => store.removeInstance(''))).toBeInstanceOf(Error);
    await store.removeInstance('..');
    await store.removeInstance('.');
    expect(existsSync(inFolder('instance-1', 'OLD.wav'))).toBe(true);
  });

  it('deletes nothing when the instances cannot be listed', async () => {
    saved('instance-1', 'OLD.wav', 31);
    const instanceIds = async () => Promise.reject(new Error('database down'));
    await startRecordingRetention({ dir, days: 30, instanceIds, logger });
    expect(existsSync(inFolder('instance-1', 'OLD.wav'))).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });
});
