import { EventEmitter } from 'events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough, Readable } from 'stream';
import { buffer } from 'stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { BridgeRecording } from '@api/integrations/channel/whatsapp/voip/bridge-recording';
import { CallSlots } from '@api/integrations/channel/whatsapp/voip/call-limits';
import { decodeAudioBase64, ffmpegPcmArgs } from '@api/integrations/channel/whatsapp/voip/voip.audio';
import { isValidCallId, VoipCallService } from '@api/integrations/channel/whatsapp/voip/voip.service';
import type { VoipAudioPlayer, VoipBackend } from '@api/integrations/channel/whatsapp/voip/voip.types';
import { CALL_ID, caught, FakeCall, FakeManager, FakeSocket, recordingOf, ring } from '../fixtures/voip-fakes';
import { pcmDurationMs, WAV_HEADER_BYTES, wavHeader, WavFileWriter } from '@api/integrations/channel/whatsapp/voip/wav';

describe('VoipCallService', () => {
  let dir: string;
  let managers: FakeManager[];
  let players: VoipAudioPlayer[];
  let emitted: { event: string; data: any }[];
  let backend: VoipBackend;
  let loadBackend: ReturnType<typeof vi.fn>;

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const service = (overrides: Partial<ConstructorParameters<typeof VoipCallService>[0]> = {}) =>
    new VoipCallService({
      enabled: true,
      recordingsDir: dir,
      maxCallSeconds: 300,
      ffmpegPath: 'ffmpeg',
      instanceId: () => 'instance-1',
      loadBackend,
      allowAutoAnswer: async () => true,
      emit: (event, data) => emitted.push({ event, data }),
      logger,
      transcode: (bytes) => Readable.from([bytes]),
      // Calls left open by other tests must not count.
      callSlots: new CallSlots(),
      ...overrides,
    });

  const attached = async (voip = service()) => {
    // Nobody can be called until it is allowed: test/unit/voip-limits.test.ts covers that.
    if (voip.enabled) voip.setSettings({ limits: { allowedDestinations: ['*'] } });
    voip.attach({ fake: 'socket' });
    await vi.waitFor(() => expect(voip.connected).toBe(true));
    return voip;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'voip-test-'));
    managers = [];
    players = [];
    emitted = [];
    backend = {
      createCallManager: vi.fn(() => {
        const manager = new FakeManager();
        managers.push(manager);
        return manager as any;
      }),
      createAudioPlayer: vi.fn(() => {
        const player = { play: vi.fn(), stop: vi.fn() };
        players.push(player);
        return player;
      }),
      createPcmResource: vi.fn((pcm) => ({ pcm, playbackDuration: 0 })),
    };
    loadBackend = vi.fn(async () => backend);
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stays inert and refuses calls when VOIP_ENABLED is off', async () => {
    const voip = service({ enabled: false });
    voip.attach({});
    expect(loadBackend).not.toHaveBeenCalled();
    expect(await caught(() => voip.place('34600000000@s.whatsapp.net'))).toMatchObject({ status: 400 });
  });

  it('says why it cannot call when the engine did not load, and forgets it on the next socket', async () => {
    loadBackend.mockRejectedValueOnce(new Error('calls need the packages baileys-voip and node-datachannel'));
    const voip = service();
    voip.setSettings({ limits: { allowedDestinations: ['*'] } });
    voip.attach({ fake: 'socket' });

    expect(await caught(() => voip.place('34600000000@s.whatsapp.net'))).toMatchObject({
      status: 400,
      message: [expect.stringContaining('VoIP engine failed to load: calls need the packages baileys-voip')],
    });
    expect(voip.connected).toBe(false);

    voip.attach({ fake: 'socket' });
    await vi.waitFor(() => expect(voip.connected).toBe(true));
  });

  it('refuses every action while disabled, before looking at the audio', async () => {
    const voip = service({ enabled: false });
    const bad = 'A' + '\n'.repeat(50_000) + '!';
    for (const action of [
      () => voip.place('34600000000@s.whatsapp.net', { audio: bad }),
      () => voip.accept(CALL_ID, { audio: bad }),
      () => voip.play(CALL_ID, bad),
      () => voip.setSettings({ audio: bad }),
      () => voip.reject(CALL_ID),
      () => voip.hangup(CALL_ID),
      () => voip.recording(CALL_ID),
    ]) {
      expect(await caught(action)).toMatchObject({ status: 400, message: ['VoIP is disabled: set VOIP_ENABLED=true'] });
    }
    expect(voip.autoAnswering).toBe(false);
  });

  it('uses only the engine of the latest socket when two attaches race', async () => {
    let release: (value: VoipBackend) => void = () => undefined;
    const slow = new Promise<VoipBackend>((resolve) => (release = resolve));
    const voip = service({ loadBackend: vi.fn(() => slow) });
    voip.attach({ fake: 'socket 1' });
    voip.attach({ fake: 'socket 2' });
    release(backend);
    await vi.waitFor(() => expect(voip.connected).toBe(true));
    expect(backend.createCallManager).toHaveBeenCalledTimes(1);
    expect(backend.createCallManager).toHaveBeenCalledWith({ fake: 'socket 2' }, expect.any(Function));
  });

  it('ends its calls and stops auto-answer timers when the socket goes away', async () => {
    const voip = await attached();
    await voip.place('34600000000@s.whatsapp.net');
    managers[0].placed[0].move('active');
    voip.setSettings({ autoAnswer: true, autoAnswerDelayMs: 500 });
    vi.useFakeTimers();
    const ringing = new FakeCall('RINGING2', '34600000001@s.whatsapp.net', 'connecting');
    const incoming = { id: 'RINGING2', from: 'x', caller: 'y@lid', isVideo: false, isGroup: false, accept: vi.fn(async () => ringing), reject: vi.fn() };
    managers[0].ringing.set('RINGING2', incoming);
    managers[0].emit('incoming', incoming);
    await voip.detach();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(incoming.accept).not.toHaveBeenCalled();
    expect(voip.status(CALL_ID)).toMatchObject({ status: 'ended', endReason: { by: 'local', reason: 'disconnected' } });
    expect(voip.status('RINGING2')).toMatchObject({ status: 'ended' });
  });

  it('keeps how a call ended when a late notice arrives', async () => {
    const voip = await attached();
    ring(managers[0]);
    await voip.reject(CALL_ID);
    managers[0].emit('missed', CALL_ID, 'timeout', {});
    expect(voip.status(CALL_ID)).toMatchObject({ status: 'rejected' });
    expect(emitted.filter((e) => e.event === 'voip.ended')).toHaveLength(1);
  });

  it('places a call through the manager of the current socket', async () => {
    const voip = await attached();
    const view = await voip.place('34600000000@s.whatsapp.net');
    expect(managers[0].place).toHaveBeenCalledWith('34600000000@s.whatsapp.net');
    expect(view).toMatchObject({ callId: CALL_ID, direction: 'outgoing', status: 'offering' });
  });

  it('destroys the manager of the old socket on reconnect, so one account never runs two engines', async () => {
    const voip = await attached();
    voip.attach({ fake: 'socket 2' });
    await vi.waitFor(() => expect(managers).toHaveLength(2));
    expect(managers[0].destroy).toHaveBeenCalledTimes(1);
    await voip.detach();
    expect(managers[1].destroy).toHaveBeenCalledTimes(1);
    expect(voip.connected).toBe(false);
  });

  it('records the other side to a WAV file and hands it out once the call ends', async () => {
    const voip = await attached();
    await voip.place('34600000000@s.whatsapp.net', { record: true });
    const call = managers[0].placed[0];
    call.move('active');
    await vi.waitFor(() => expect(call.receiver.subscribe).toHaveBeenCalled());
    const pcm = Buffer.alloc(32_000, 1); // one second of call audio
    call.receiverStream.write(pcm);
    call.move('ended', { by: 'peer' });

    await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ recording: { available: true } }));
    const view = voip.status(CALL_ID) as any;
    expect(view).toMatchObject({
      status: 'ended',
      endReason: { by: 'peer' },
      recording: { bytes: 32_000, durationMs: 1_000 },
      stats: { rtpReceived: 120 },
    });

    const file = recordingOf(join(dir, 'instance-1'));
    expect(existsSync(file)).toBe(true);
    const recording = await voip.recording(CALL_ID);
    const wav = Buffer.from(recording.base64, 'base64');
    expect(recording.mimetype).toBe('audio/wav');
    expect(wav.length).toBe(WAV_HEADER_BYTES + 32_000);
    expect(wav.readUInt32LE(40)).toBe(32_000);
    expect(emitted.map((e) => e.event)).toContain('voip.ended');
  });

  it('does not record unless asked to', async () => {
    const voip = await attached();
    await voip.place('34600000000@s.whatsapp.net');
    const call = managers[0].placed[0];
    call.move('active');
    call.move('ended', { by: 'peer' });
    expect(call.receiver.subscribe).not.toHaveBeenCalled();
    expect(voip.status().settings).toMatchObject({ record: false });
  });

  it('does not record when asked not to', async () => {
    const voip = await attached();
    await voip.place('34600000000@s.whatsapp.net', { record: false });
    const call = managers[0].placed[0];
    call.move('active');
    call.move('ended', { by: 'local' });
    expect(call.receiver.subscribe).not.toHaveBeenCalled();
    expect(await caught(() => voip.recording(CALL_ID))).toMatchObject({ status: 404 });
  });

  it('plays the clip into the call once it is active', async () => {
    const voip = await attached();
    const clip = Buffer.from('fake mp3 bytes');
    await voip.place('34600000000@s.whatsapp.net', { audio: clip.toString('base64') });
    const call = managers[0].placed[0];
    expect(players).toHaveLength(0);
    call.move('active');
    expect(players).toHaveLength(1);
    expect(call.subscribe).toHaveBeenCalledWith(players[0]);
    expect(players[0].play).toHaveBeenCalledTimes(1);
    expect(voip.status(CALL_ID)).toMatchObject({ played: { clips: 1 } });
  });

  it('reports a clip that fails to play instead of staying silent', async () => {
    const voip = await attached();
    const player = Object.assign(new EventEmitter(), { play: vi.fn(), stop: vi.fn() });
    backend.createAudioPlayer = vi.fn(() => player);
    await voip.place('34600000000@s.whatsapp.net', { audio: Buffer.from('clip').toString('base64'), record: false });
    managers[0].placed[0].move('active');
    player.emit('error', new Error('ffmpeg exited with 1'));
    expect(voip.status(CALL_ID)).toMatchObject({ error: 'audio failed: ffmpeg exited with 1' });
  });

  it('reports a clip whose decoding fails, which the real player would only go idle on', async () => {
    const failing = new PassThrough();
    const voip = await attached(service({ transcode: () => failing }));
    await voip.place('34600000000@s.whatsapp.net', { audio: Buffer.from('clip').toString('base64') });
    managers[0].placed[0].move('active');
    failing.destroy(new Error('ffmpeg exited with 1: Invalid data found when processing input'));
    await vi.waitFor(() =>
      expect(voip.status(CALL_ID)).toMatchObject({
        error: 'audio failed: ffmpeg exited with 1: Invalid data found when processing input',
      }),
    );
  });

  describe('audio bridge', () => {
    let sockets: FakeSocket[];
    const bridged = () =>
      service({
        bridgeUrl: 'ws://bridge:8095/call',
        bridgeToken: 'lab-token',
        openBridge: (url, headers) => {
          const socket = new FakeSocket(url, headers);
          sockets.push(socket);
          // The connector is ready to speak at once.
          queueMicrotask(() => socket.open());
          return socket;
        },
      });

    beforeEach(() => {
      sockets = [];
    });

    it('keeps the first two seconds of an oversized reply and reports the excess', async () => {
      const output = new PassThrough({ highWaterMark: 128000 });
      const mix = new BridgeRecording(output);
      mix.push('agent', Buffer.alloc(64002, 1));
      mix.end();
      expect(mix.droppedBytes).toBe(2);
      expect((await buffer(output)).length).toBe(64000);
    });

    it('catches up after a delayed tick and flushes queued audio under backpressure', async () => {
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      try {
        const output = new PassThrough();
        const mix = new BridgeRecording(output);
        clock.mockReturnValue(60);
        mix.push('agent', Buffer.alloc(1920, 1));
        vi.spyOn(output, 'writableNeedDrain', 'get').mockReturnValue(true);
        mix.end();
        expect(await buffer(output)).toEqual(Buffer.concat([Buffer.alloc(1920), Buffer.alloc(1920, 1)]));
      } finally {
        clock.mockRestore();
      }
    });

    it.each([20, 50, 100, 200, 350, 500])('keeps two voices together when the process stops %i ms between them', async (ms) => {
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      try {
        const output = new PassThrough({ highWaterMark: 128000 });
        const mix = new BridgeRecording(output);
        mix.push('agent', Buffer.alloc(1920, 1));
        clock.mockReturnValue(ms);
        mix.push('agent', Buffer.alloc(1920, 1));
        mix.push('caller', Buffer.alloc(3840, 2));
        mix.end();
        const file = await buffer(output);
        expect(file.subarray(0, 3840)).toEqual(Buffer.alloc(3840, 3));
        // The file still lasts as long as the call.
        expect(file).toHaveLength(Math.max(3840, Math.floor(ms / 20) * 640));
      } finally {
        clock.mockRestore();
      }
    });

    it('leaves the time of a stop before the voice that comes after it, in every turn', async () => {
      vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      try {
        const output = new PassThrough({ highWaterMark: 128000 });
        const mix = new BridgeRecording(output);
        mix.push('agent', Buffer.alloc(640, 1));
        clock.mockReturnValue(20);
        vi.advanceTimersByTime(20);
        clock.mockReturnValue(80);
        mix.push('agent', Buffer.alloc(640, 1));
        mix.end();
        expect(await buffer(output)).toEqual(Buffer.concat([Buffer.alloc(640, 1), Buffer.alloc(1920), Buffer.alloc(640, 1)]));
      } finally {
        clock.mockRestore();
        vi.useRealTimers();
      }
    });

    it('loses no voice for what a stop left to write', async () => {
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      try {
        const output = new PassThrough({ highWaterMark: 128000 });
        const mix = new BridgeRecording(output);
        mix.push('agent', Buffer.alloc(1_900 * 32, 1));
        clock.mockReturnValue(500);
        mix.push('agent', Buffer.alloc(500 * 32, 1));
        mix.end();
        expect(mix.droppedBytes).toBe(0);
        expect(await buffer(output)).toEqual(Buffer.alloc(2_400 * 32, 1));
      } finally {
        clock.mockRestore();
      }
    });

    it('mixes caller and agent into one WAV only on request', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true, record: true });
      const call = managers[0].placed[0];
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      try {
        call.move('active');
        sockets[0].open();
        call.receiverStream.write(Buffer.from([1, 0, 0, 0, 255, 127]));
        await vi.waitFor(() => expect(sockets[0].sent).toHaveLength(1));
        sockets[0].receive(Buffer.from([0, 0, 2, 0, 1, 0]));
        call.move('ended', { by: 'peer', reason: 'terminate' });
      } finally {
        clock.mockRestore();
      }
      await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ recording: { available: true } }));
      const wav = Buffer.from((await voip.recording(CALL_ID)).base64, 'base64');
      expect(wav.readInt16LE(WAV_HEADER_BYTES)).toBe(1);
      expect(wav.readInt16LE(WAV_HEADER_BYTES + 2)).toBe(2);
      expect(wav.readInt16LE(WAV_HEADER_BYTES + 4)).toBe(32767);
    });

    it('streams the other side to the bridge and plays what the bridge sends back', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true, audio: Buffer.from('clip').toString('base64') });
      const call = managers[0].placed[0];
      // The connector is there before anybody answers.
      expect(sockets).toHaveLength(1);
      call.move('active');

      expect(sockets).toHaveLength(1);
      const socket = sockets[0];
      const url = new URL(socket.url);
      // WhatsApp had given the call no id yet when it connected.
      expect(url.searchParams.get('callId')).toBe((voip.status(CALL_ID) as any).bridge.sessionId);
      expect(url.searchParams.get('instance')).toBe('instance-1');
      expect(url.searchParams.get('direction')).toBe('outgoing');
      expect(socket.headers).toEqual({ authorization: 'Bearer lab-token' });
      // The bridge speaks for us: the greeting clip is not played over it.
      expect(players[0].play).toHaveBeenCalledTimes(1);
      expect(voip.status(CALL_ID)).toMatchObject({ played: { clips: 0 } });

      socket.open();
      call.receiverStream.write(Buffer.alloc(1920, 1));
      await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
      expect(voip.status(CALL_ID)).not.toHaveProperty('recording');
      expect(socket.sent[0]).toEqual(Buffer.alloc(1920, 1));

      const speaker = (backend.createPcmResource as any).mock.calls[0][0] as PassThrough;
      const heard: Buffer[] = [];
      speaker.on('data', (chunk: Buffer) => heard.push(chunk));
      socket.receive(Buffer.alloc(1920, 7));
      await vi.waitFor(() => expect(Buffer.concat(heard)).toEqual(Buffer.alloc(1920, 7)));
      expect(voip.status(CALL_ID)).toMatchObject({
        bridge: { connected: true, sentBytes: 1920, receivedBytes: 1920 },
      });
    });

    it('hangs up when the bridge goes away, and closes the bridge when the call ends', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true });
      const call = managers[0].placed[0];
      call.move('active');
      sockets[0].open();
      sockets[0].closeFromServer(1011, 'agent left');
      expect(call.hangup).toHaveBeenCalledTimes(1);
      expect(voip.status(CALL_ID)).toMatchObject({ status: 'ended', bridge: { closed: 'bridge closed (1011: agent left)' } });

      managers[0].place.mockImplementationOnce(async (jid: string) => new FakeCall('SECOND', jid, 'offering'));
      const second = await voip.place('34600000001@s.whatsapp.net', { bridge: true });
      const secondCall = (managers[0].place as any).mock.results[1].value as Promise<FakeCall>;
      const live = await secondCall;
      live.move('active');
      live.move('ended', { by: 'peer', reason: 'terminate' });
      expect(sockets[1].close).toHaveBeenCalledTimes(1);
      expect(voip.status(second.callId)).toMatchObject({ bridge: { connected: false, closed: 'call ended' } });
    });

    it('hands calls it answers by itself to the bridge when asked', async () => {
      const voip = await attached(bridged());
      voip.setSettings({ autoAnswer: true, autoAnswerDelayMs: 0, bridge: true });
      const { incoming, answered } = ring(managers[0]);
      await vi.waitFor(() => expect(incoming.accept).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ status: 'connecting' }));
      answered.move('active');
      expect(sockets).toHaveLength(1);
      expect(new URL(sockets[0].url).searchParams.get('direction')).toBe('incoming');
    });

    it('refuses to bridge a call when no bridge is set up', async () => {
      const voip = await attached();
      expect(await caught(() => voip.place('34600000000@s.whatsapp.net', { bridge: true }))).toMatchObject({
        status: 400,
      });
      expect(await caught(() => voip.setSettings({ bridge: true }))).toMatchObject({ status: 400 });
      expect(managers[0].place).not.toHaveBeenCalled();
    });

    it('drops audio instead of queueing it when the bridge falls behind', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true });
      const call = managers[0].placed[0];
      call.move('active');
      sockets[0].open();
      sockets[0].bufferedAmount = 1_000_000;
      call.receiverStream.write(Buffer.alloc(1920, 1));
      await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ bridge: { droppedBytes: 1920 } }));
      expect(sockets[0].sent).toHaveLength(0);
    });

    it('holds up to three seconds of agent voice, and drops the rest', async () => {
      const now = vi.spyOn(performance, 'now').mockReturnValue(1_000_000);
      try {
        const voip = await attached(bridged());
        await voip.place('34600000000@s.whatsapp.net', { bridge: true });
        managers[0].placed[0].move('active');
        sockets[0].open();
        const speaker = (backend.createPcmResource as any).mock.calls[0][0] as PassThrough;
        speaker.on('data', () => undefined);
        const resource = (backend.createPcmResource as any).mock.results[0].value;
        // Four seconds of agent audio arrive at once: the first three (50 frames of 60 ms) are kept.
        for (let i = 0; i < 67; i++) sockets[0].receive(Buffer.alloc(1920, 7));
        expect(voip.status(CALL_ID)).toMatchObject({
          bridge: { receivedBytes: 50 * 1920, droppedBytes: 17 * 1920, agentVoice: { lostBytes: 17 * 1920 } },
        });
        // Once some of it has played, audio is taken again.
        resource.playbackDuration = 60;
        sockets[0].receive(Buffer.alloc(1920, 7));
        expect(voip.status(CALL_ID)).toMatchObject({ bridge: { receivedBytes: 51 * 1920 } });
      } finally {
        now.mockRestore();
      }
    });

    it('drops a message far bigger than any the bridge sends', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true });
      managers[0].placed[0].move('active');
      sockets[0].open();
      sockets[0].receive(Buffer.alloc(1024 * 1024, 7));
      expect(voip.status(CALL_ID)).toMatchObject({ bridge: { receivedBytes: 0, droppedBytes: 1024 * 1024 } });
    });

    it('ignores bridge audio that arrives once the call has ended', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true });
      const call = managers[0].placed[0];
      call.move('active');
      const socket = sockets[0];
      socket.close.mockImplementation(() => undefined);
      socket.open();
      const speaker = (backend.createPcmResource as any).mock.calls[0][0] as PassThrough;
      const failed = vi.fn();
      speaker.on('error', failed);
      speaker.on('data', () => undefined);
      call.move('ended', { by: 'peer', reason: 'terminate' });
      for (let i = 0; i < 5; i++) socket.receive(Buffer.alloc(1920, 7));
      await new Promise((resolve) => setImmediate(resolve));
      expect(failed).not.toHaveBeenCalled();
    });

    it('refuses to play a clip over the bridge, which would cut the agent off', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true });
      managers[0].placed[0].move('active');
      expect(await caught(() => voip.play(CALL_ID, Buffer.from('clip').toString('base64')))).toMatchObject({
        status: 400,
      });
      expect(players[0].play).toHaveBeenCalledTimes(1);
    });

    it('refuses to accept onto a missing or wrong bridge before answering', async () => {
      const voip = await attached();
      const { incoming } = ring(managers[0]);
      expect(await caught(() => voip.accept(CALL_ID, { bridge: true }))).toMatchObject({ status: 400 });
      expect(incoming.accept).not.toHaveBeenCalled();

      const wrong = await attached(service({ bridgeUrl: 'http://bridge:8095/call' }));
      expect(await caught(() => wrong.place('34600000000@s.whatsapp.net', { bridge: true }))).toMatchObject({
        status: 400,
        message: ['VOIP_BRIDGE_URL must be a ws:// or wss:// URL'],
      });
    });

    it('keeps the bridge credential out of logs, status and events when echoed by a peer', async () => {
      const voip = await attached(bridged());
      await voip.place('34600000000@s.whatsapp.net', { bridge: true });
      managers[0].placed[0].move('active');
      sockets[0].open();
      sockets[0].closeFromServer(1011, 'rejected lab-token');
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('rejected [redacted]'));
      for (const log of Object.values(logger)) {
        expect(JSON.stringify(log.mock.calls)).not.toContain('lab-token');
      }
      expect(JSON.stringify([emitted, voip.status(CALL_ID)])).not.toContain('lab-token');
    });

    it('neither dials nor answers when the bridge cannot be opened, and reports it', async () => {
      const voip = await attached(
        service({
          bridgeUrl: 'ws://bridge:8095/call',
          openBridge: () => {
            throw new Error('connection refused');
          },
        }),
      );
      const refused = 'The voice connector did not take the call: connection refused';
      expect(await caught(() => voip.place('34600000000@s.whatsapp.net', { bridge: true }))).toMatchObject({
        status: 503,
        message: refused,
      });
      expect(managers[0].place).not.toHaveBeenCalled();

      const { incoming } = ring(managers[0]);
      expect(await caught(() => voip.accept(CALL_ID, { bridge: true }))).toMatchObject({ status: 503 });
      expect(incoming.accept).not.toHaveBeenCalled();
      expect(voip.status(CALL_ID)).toMatchObject({ status: 'ringing', error: `bridge failed: ${refused}` });
      expect(emitted).toContainEqual({ event: 'voip.error', data: { callId: CALL_ID, error: `bridge failed: ${refused}` } });
    });

    it('does not report a failure when the caller gives up before the bridge opens', async () => {
      const voip = await attached(
        service({
          bridgeUrl: 'ws://bridge:8095/call',
          openBridge: (url, headers) => {
            const socket = new FakeSocket(url, headers);
            sockets.push(socket);
            return socket;
          },
        }),
      );
      const { incoming } = ring(managers[0]);
      const accepting = caught(() => voip.accept(CALL_ID, { bridge: true }));
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      // A real WebSocket closed while still connecting fires an error with no message, then close 1006.
      sockets[0].close.mockImplementation(() => {
        sockets[0].emit('error', { error: new TypeError('') });
        sockets[0].closeFromServer(1006, '');
      });
      managers[0].emit('missed', CALL_ID, 'remote', {});
      expect(await accepting).toMatchObject({ status: 404 });
      expect(sockets[0].close).toHaveBeenCalledTimes(1);
      expect(incoming.accept).not.toHaveBeenCalled();
      expect(voip.status(CALL_ID).error).toBeUndefined();
      expect(emitted.filter((e) => e.event === 'voip.error')).toHaveLength(0);
    });
  });

  it('refuses to play into a call that is not active yet', async () => {
    const voip = await attached();
    await voip.place('34600000000@s.whatsapp.net');
    expect(await caught(() => voip.play(CALL_ID, Buffer.from('x').toString('base64')))).toMatchObject({
      status: 400,
    });
  });

  it('leaves an unconfirmed caller ringing even when the offer claims the allowed number', async () => {
    const allowAutoAnswer = vi.fn(async () => false);
    const voip = await attached(service({ allowAutoAnswer }));
    voip.setSettings({ autoAnswer: true, autoAnswerDelayMs: 0 });
    vi.useFakeTimers();
    const { incoming } = ring(managers[0]);
    await vi.advanceTimersByTimeAsync(500);
    expect(allowAutoAnswer).toHaveBeenCalledWith(incoming.from);
    expect(incoming.accept).not.toHaveBeenCalled();
    expect(incoming.reject).not.toHaveBeenCalled();
  });

  it('answers incoming calls automatically when auto-answer is on, after the delay', async () => {
    const voip = await attached();
    voip.setSettings({ autoAnswer: true, autoAnswerDelayMs: 500, record: false });
    vi.useFakeTimers();
    const { incoming, answered } = ring(managers[0]);
    expect(emitted.find((e) => e.event === 'voip.incoming')?.data).toMatchObject({ callId: CALL_ID, autoAnswer: true });
    expect(incoming.accept).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(incoming.accept).toHaveBeenCalledTimes(1);
    answered.move('active');
    expect(voip.status(CALL_ID)).toMatchObject({ direction: 'incoming', status: 'active' });
  });

  it('leaves incoming calls ringing when auto-answer is off, and never auto-answers group calls', async () => {
    const voip = await attached();
    vi.useFakeTimers();
    const first = ring(managers[0]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(first.incoming.accept).not.toHaveBeenCalled();

    voip.setSettings({ autoAnswer: true, autoAnswerDelayMs: 0 });
    const group = ring(managers[0], { isGroup: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(group.incoming.accept).not.toHaveBeenCalled();
  });

  describe('automatic answer policy', () => {
    const policy = { autoAnswer: true, autoAnswerMode: 'all' as const, autoAnswerDelayMs: 15000 };
    const offer = (manager: FakeManager, id: string, group = false) => {
      const from = String(id.length) + '@lid';
      const call = new FakeCall(id, from, 'connecting');
      const incoming = { id, from, isGroup: group, accept: vi.fn(async () => call), reject: vi.fn() };
      manager.ringing.set(id, incoming);
      manager.emit('incoming', incoming);
      return { incoming, call };
    };

    it.each(['endedElsewhere', 'missed'])('cancels the full 15-second wait on %s', async (event) => {
      const voip = await attached();
      voip.setSettings(policy);
      vi.useFakeTimers();
      const { incoming } = offer(managers[0], 'FIRST');
      await vi.advanceTimersByTimeAsync(14999);
      expect(incoming.accept).not.toHaveBeenCalled();
      managers[0].emit(event, incoming.id, 'ended');
      await vi.advanceTimersByTimeAsync(1000);
      expect(incoming.accept).not.toHaveBeenCalled();
      expect(incoming.reject).not.toHaveBeenCalled();
    });

    it('reserves one slot, skips groups and admits the next call after hangup', async () => {
      const voip = await attached();
      voip.setSettings(policy);
      vi.useFakeTimers();
      const group = offer(managers[0], 'GROUP', true);
      const first = offer(managers[0], 'ONE');
      const second = offer(managers[0], 'TWO');
      await vi.advanceTimersByTimeAsync(14999);
      expect(first.incoming.accept).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(group.incoming.accept).not.toHaveBeenCalled();
      expect(first.incoming.accept).toHaveBeenCalledOnce();
      expect(second.incoming.accept).not.toHaveBeenCalled();
      await first.call.hangup();
      const third = offer(managers[0], 'NEXT');
      await vi.advanceTimersByTimeAsync(15000);
      expect(third.incoming.accept).toHaveBeenCalledOnce();
    });

    it.each(['list', 'all'] as const)('counts attempts by confirmed origin in a rolling hour in %s mode', async (mode) => {
      const voip = await attached(service({ confirmedNumber: async () => String(Date.UTC(2020, 0, 1)) }));
      voip.setSettings({ ...policy, autoAnswerMode: mode, autoAnswerNumbers: [String(Date.UTC(2020, 0, 1))] });
      vi.useFakeTimers();
      for (const id of ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE']) {
        if (id === 'FIVE') await vi.advanceTimersByTimeAsync(3600000);
        const { incoming, call } = offer(managers[0], id);
        await vi.advanceTimersByTimeAsync(15000);
        expect(incoming.accept).toHaveBeenCalledTimes(id === 'FOUR' ? 0 : 1);
        await call.hangup();
      }
    });

    it('requires a confirmed match in list mode', async () => {
      const allowed = String(Date.now());
      const confirmedNumber = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(allowed.slice(1)).mockResolvedValueOnce(allowed);
      const voip = await attached(service({ confirmedNumber }));
      voip.setSettings({ ...policy, autoAnswerMode: 'list', autoAnswerNumbers: [allowed] });
      vi.useFakeTimers();
      for (const id of ['UNKNOWN', 'OTHER', 'MATCH']) {
        const { incoming } = offer(managers[0], id);
        await vi.advanceTimersByTimeAsync(15000);
        expect(incoming.accept).toHaveBeenCalledTimes(id === 'MATCH' ? 1 : 0);
        expect(incoming.reject).not.toHaveBeenCalled();
      }
    });

    describe('says in the log why a call keeps ringing in list mode', () => {
      const known = ['346', '00001234'].join('');
      const rings = async (number: string | undefined, settings: object = {}, meanwhile = (_id: string) => undefined) => {
        const voip = await attached(service({ confirmedNumber: async () => number }));
        voip.setSettings({ ...policy, autoAnswerMode: 'list', autoAnswerNumbers: ['5550100'], ...settings });
        vi.useFakeTimers();
        logger.warn.mockClear();
        const { incoming } = offer(managers[0], 'RINGING');
        meanwhile('RINGING');
        await vi.advanceTimersByTimeAsync(15000);
        expect(incoming.accept).not.toHaveBeenCalled();
        return logger.warn.mock.calls.flat().join('\n');
      };

      it('with the end of the number and the name of the setting, and not the whole number', async () => {
        const said = await rings(known);
        expect(said).toMatch(/1234.*autoAnswerNumbers/);
        expect(said).not.toContain(known.slice(0, -4));
      });

      it('also when WhatsApp does not tell the number', async () => {
        expect(await rings(undefined)).toMatch(/number.*autoAnswerNumbers/);
      });

      it('but not when the call has already ended', async () => {
        expect(await rings(known, {}, (id) => void managers[0].emit('missed', id, 'remote', {}))).toBe('');
      });
    });

    it('preserves the hourly budget across restarts and defaults to a 15-second delay', async () => {
      const row = { config: { autoAnswer: true, autoAnswerMode: 'all' }, attempts: [] as unknown[] };
      const settingsStore = {
        read: async () => row,
        saveAttempts: async (_id: string, attempts: unknown[]) => { row.attempts = attempts; },
        write: vi.fn(),
      };
      for (let i = 0; i < 4; i++) {
        const voip = await attached(service({ settingsStore }));
        await voip.restoreSettings();
        vi.useFakeTimers();
        const { incoming, call } = offer(managers[i], 'QUEUE' + i);
        await vi.advanceTimersByTimeAsync(14999);
        expect(incoming.accept).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(incoming.accept).toHaveBeenCalledTimes(i === 3 ? 0 : 1);
        await call.hangup();
        vi.useRealTimers();
        await voip.detach();
      }
    });

    it('rechecks pickup while a quota write is pending', async () => {
      let release = () => {};
      const settingsStore = {
        read: async () => ({ config: policy }),
        saveAttempts: () => new Promise<void>((resolve) => { release = resolve; }),
        write: vi.fn(),
      };
      const voip = await attached(service({ settingsStore }));
      await voip.restoreSettings();
      vi.useFakeTimers();
      const { incoming } = offer(managers[0], 'RACE');
      await vi.advanceTimersByTimeAsync(15000);
      managers[0].emit('endedElsewhere', incoming.id, 'answered');
      release();
      await vi.advanceTimersByTimeAsync(1);
      expect(incoming.accept).not.toHaveBeenCalled();
    });

    it('restores persisted policy by instance and never applies a rejected update', async () => {
      const rows = new Map<string, { config: unknown; attempts?: unknown }>();
      const settingsStore = {
        read: async (id: string) => rows.get(id),
        saveAttempts: async (id: string, attempts: unknown) => { rows.get(id)!.attempts = attempts; },
        write: vi.fn(async (id: string, config: unknown) => { rows.set(id, { config }); }),
      };
      const first = service({ settingsStore });
      await first.updateSettings(policy);
      const restarted = service({ settingsStore });
      await restarted.restoreSettings();
      expect(restarted.status()).toMatchObject({ settings: policy });
      rows.set('missing-url', { config: { ...policy, bridge: true } });
      const offline = service({ settingsStore, instanceId: () => 'missing-url' });
      await offline.restoreSettings();
      expect(offline.autoAnswering).toBe(false);
      await offline.updateSettings({ bridge: false });
      const other = service({ settingsStore, instanceId: () => 'another' });
      await other.restoreSettings();
      expect(other.autoAnswering).toBe(false);
      settingsStore.write.mockRejectedValueOnce(new Error('unavailable'));
      await expect(other.updateSettings(policy)).rejects.toBeDefined();
      expect(other.autoAnswering).toBe(false);
    });
  });

  it('rejects a ringing call on request', async () => {
    const voip = await attached();
    const { incoming } = ring(managers[0]);
    const view = await voip.reject(CALL_ID);
    expect(incoming.reject).toHaveBeenCalledTimes(1);
    expect(view).toMatchObject({ status: 'rejected', direction: 'incoming' });
  });

  it('hangs up a call that reaches the maximum duration', async () => {
    const voip = await attached(service({ maxCallSeconds: 60 }));
    vi.useFakeTimers();
    await voip.place('34600000000@s.whatsapp.net', { maxDurationSeconds: 3600, record: false });
    const call = managers[0].placed[0];
    call.move('active');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(call.hangup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(call.hangup).toHaveBeenCalledTimes(1);
  });

  it('refuses call ids that are not ids before touching the disk', async () => {
    const voip = await attached();
    for (const callId of ['../../etc/passwd', 'a/b', '', 'x'.repeat(65)]) {
      expect(await caught(() => voip.recording(callId))).toMatchObject({ status: 400 });
    }
    expect(isValidCallId(CALL_ID)).toBe(true);
  });

  it('counts relay packets only for calls that are up', async () => {
    let onStats: (stats: any) => void;
    backend.createCallManager = vi.fn((_sock, callback) => {
      onStats = callback;
      const manager = new FakeManager();
      managers.push(manager);
      return manager as any;
    });
    const voip = await attached();
    await voip.place('34600000000@s.whatsapp.net', { record: false });
    onStats({ sentPackets: 5, sentBytes: 500, shedAll: 0, maxBacklog: 0 });
    managers[0].placed[0].move('active');
    onStats({ sentPackets: 80, sentBytes: 8_000, shedAll: 1, maxBacklog: 0 });
    expect(voip.status(CALL_ID)).toMatchObject({ relay: { sentPackets: 80, sentBytes: 8_000, shedAll: 1 } });

    // With another call up nobody knows whose packets they are.
    (voip as any).entries.set('OTHER', { view: { status: 'active', relay: { sentPackets: 0 } } });
    onStats({ sentPackets: 80, sentBytes: 8_000, shedAll: 1, maxBacklog: 0 });
    for (const [callId, sentPackets] of [[CALL_ID, 80], ['OTHER', 0]] as const) {
      expect(voip.status(callId)).toMatchObject({ relay: { sentPackets, partial: true } });
    }
  });
});

describe('decodeAudioBase64', () => {
  it('takes plain base64 and data URIs', () => {
    expect(decodeAudioBase64(Buffer.from('hello').toString('base64')).toString()).toBe('hello');
    expect(decodeAudioBase64('data:audio/mpeg;base64,' + Buffer.from('hi').toString('base64')).toString()).toBe('hi');
  });

  it('takes base64 split over lines', () => {
    const encoded = Buffer.from('hello world, this is a clip').toString('base64');
    expect(decodeAudioBase64(encoded.slice(0, 10) + '\r\n' + encoded.slice(10)).toString()).toBe(
      'hello world, this is a clip',
    );
  });

  it('checks a crafted string full of line breaks in linear time', async () => {
    const crafted = 'A' + '\n'.repeat(400_000) + '!';
    const started = Date.now();
    expect(await caught(() => decodeAudioBase64(crafted))).toMatchObject({ status: 400 });
    // The old pattern took 157 s on this input.
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('never treats the input as a place to read from', () => {
    // A path-looking string is just base64 text: it is decoded, never opened.
    expect(decodeAudioBase64('/etc/passwd')).toEqual(Buffer.from('/etc/passwd', 'base64'));
  });

  it('refuses URLs, empty and oversized input', async () => {
    for (const input of ['https://example.com/a.mp3', 'file:///etc/passwd', '', '   ']) {
      expect(await caught(() => decodeAudioBase64(input))).toMatchObject({ status: 400 });
    }
    expect(await caught(() => decodeAudioBase64(Buffer.alloc(2_000).toString('base64'), 1_000))).toMatchObject({
      status: 400,
    });
  });
});

describe('ffmpegPcmArgs', () => {
  it('limits FFmpeg to the pipes before it opens the input, and outputs call PCM', () => {
    const args = ffmpegPcmArgs();
    const whitelist = args.indexOf('-protocol_whitelist');
    expect(whitelist).toBeGreaterThanOrEqual(0);
    expect(args[whitelist + 1]).toBe('pipe');
    expect(whitelist).toBeLessThan(args.indexOf('-i'));
    expect(args.slice(args.indexOf('-f'))).toEqual(['-f', 's16le', '-ar', '16000', '-ac', '1', 'pipe:1']);
  });
});

describe('WAV recording', () => {
  it('writes a 16 kHz mono 16-bit header with the right sizes', () => {
    const header = wavHeader(64_000);
    expect(header.toString('ascii', 0, 4)).toBe('RIFF');
    expect(header.readUInt32LE(4)).toBe(36 + 64_000);
    expect(header.toString('ascii', 8, 16)).toBe('WAVEfmt ');
    expect(header.readUInt16LE(20)).toBe(1);
    expect(header.readUInt16LE(22)).toBe(1);
    expect(header.readUInt32LE(24)).toBe(16_000);
    expect(header.readUInt32LE(28)).toBe(32_000);
    expect(header.readUInt16LE(32)).toBe(2);
    expect(header.readUInt16LE(34)).toBe(16);
    expect(header.toString('ascii', 36, 40)).toBe('data');
    expect(header.readUInt32LE(40)).toBe(64_000);
    expect(pcmDurationMs(64_000)).toBe(2_000);
  });

  it('patches the header with the PCM length when the stream ends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'voip-wav-'));
    try {
      const file = join(dir, 'call.wav');
      const writer = new WavFileWriter(file);
      writer.write(Buffer.alloc(1_000, 7));
      writer.write(Buffer.alloc(600, 9));
      await new Promise<void>((resolve, reject) => writer.end((error?: Error | null) => (error ? reject(error) : resolve())));
      const wav = readFileSync(file);
      expect(wav.length).toBe(WAV_HEADER_BYTES + 1_600);
      expect(wav.readUInt32LE(4)).toBe(36 + 1_600);
      expect(wav.readUInt32LE(40)).toBe(1_600);
      expect(wav[WAV_HEADER_BYTES]).toBe(7);
      expect(wav[wav.length - 1]).toBe(9);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
