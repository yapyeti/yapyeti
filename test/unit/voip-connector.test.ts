import { spawn } from 'child_process';
import { once } from 'events';
import { createHash } from 'crypto';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { createServer } from 'http';
import { type AddressInfo, connect as connectTcp, createServer as createTcpServer } from 'net';
import { lookup } from 'node:dns/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { buffer } from 'stream/consumers';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));
vi.mock('node:dns/promises', async (original) => {
  const dns = await original<typeof import('node:dns/promises')>();
  return { ...dns, lookup: vi.fn(dns.lookup) };
});

import { BridgeRecording } from '@api/integrations/channel/whatsapp/voip/bridge-recording';
import { CallSlots } from '@api/integrations/channel/whatsapp/voip/call-limits';
import { parseConnectorMessage } from '@api/integrations/channel/whatsapp/voip/connector-protocol';
import {
  connectorUrlProblem,
  isAllowedConnectorHost,
  openConnectorSocket,
} from '@api/integrations/channel/whatsapp/voip/connector-target';
import { VoipCallService } from '@api/integrations/channel/whatsapp/voip/voip.service';
import { limitsNeedGlobalKey } from '@api/routes/voip.router';
import { voipSettingsSchema } from '@validate/voip.schema';
import { validate } from 'jsonschema';
import { WebSocket } from 'ws';
import { CALL_ID, caught, FakeCall, FakeManager, FakeSocket, recordingOf, ring } from '../fixtures/voip-fakes';

const NUMBER = '34600000000';
const JID = `${NUMBER}@s.whatsapp.net`;
const OWN_URL = 'wss://voice.example.test/call?key=provider-key';
/** Milliseconds of loud call audio. */
const voice = (ms: number) => Buffer.alloc(ms * 32, 0x11);
const silence = (ms: number) => Buffer.alloc(ms * 32);

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup(options: Record<string, unknown> = {}, settings: Record<string, unknown> = {}, stuckPlayer = false) {
  const manager = new FakeManager();
  const sockets: FakeSocket[] = [];
  const emitted: any[] = [];
  const speakers: Buffer[][] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const player = { play: vi.fn(), stop: vi.fn() };
  const voip = new VoipCallService({
    enabled: true,
    recordingsDir: '/nonexistent',
    maxCallSeconds: 300,
    ffmpegPath: 'ffmpeg',
    instanceId: () => 'instance-1',
    instanceName: () => 'support',
    loadBackend: async () =>
      ({
        createCallManager: () => manager,
        createAudioPlayer: () => player,
        createPcmResource: (pcm: PassThrough) => {
          const heard: Buffer[] = [];
          speakers.push(heard);
          pcm.on('data', (chunk: Buffer) => heard.push(chunk));
          if (stuckPlayer) return { playbackDuration: 0 };
          // It plays what it is given at once.
          return {
            get playbackDuration() {
              return Buffer.concat(heard).length / 32;
            },
          };
        },
      }) as any,
    emit: (event, data) => emitted.push({ event, data }),
    logger,
    callSlots: new CallSlots(),
    bridgeUrl: 'ws://bridge:8095/call',
    bridgeToken: 'server-token',
    openBridge: (url: string, headers: Record<string, string>) => {
      sockets.push(new FakeSocket(url, headers));
      return sockets.at(-1);
    },
    ...options,
  });
  voip.setSettings({ limits: { allowedDestinations: ['*'] }, ...settings });
  voip.attach({});
  await vi.waitFor(() => expect(voip.connected).toBe(true));
  cleanups.push(() => voip.detach());

  const socket = async () => {
    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    return sockets.at(-1);
  };
  /** An outgoing call with its connector ready. */
  const place = async () => {
    const placing = voip.place(JID, { bridge: true });
    (await socket()).open();
    await placing;
    return { call: manager.placed[0], socket: sockets.at(-1) };
  };
  const heard = () => Buffer.concat(speakers.flat());
  const bridge = () => (voip.status(CALL_ID) as any).bridge;
  return { voip, manager, sockets, emitted, logger, socket, place, heard, bridge, speakers };
}

describe('connector messages', () => {
  const parse = (message: unknown) => parseConnectorMessage(JSON.stringify(message));

  it('takes the requests of version 1', () => {
    expect(parse({ v: 1, type: 'clear' })).toEqual({ type: 'clear' });
    expect(parse({ v: 1, type: 'hangup' })).toEqual({ type: 'hangup' });
    expect(parse({ v: 1, type: 'hangup', reason: 'bye' })).toEqual({ type: 'hangup', reason: 'bye' });
    expect(parse({ v: 1, type: 'dtmf', digits: '12#' })).toEqual({ type: 'dtmf', digits: '12#' });
    const transfer = { type: 'transfer', id: 't1', target: { type: 'whatsapp', number: NUMBER } };
    expect(parse({ v: 1, ...transfer, future: true })).toEqual(transfer);
  });

  it.each([
    'not json',
    'null',
    '[]',
    '1',
    '{"type":"clear"}',
    '{"v":2,"type":"clear"}',
    '{"v":1,"type":"toString"}',
    '{"v":1,"type":"hangup","reason":7}',
    '{"v":1,"type":"dtmf","digits":"hello"}',
    '{"v":1,"type":"transfer","id":"t1"}',
    '{"v":1,"type":"transfer","id":"t1","target":{"type":"sip","number":"34600000000"}}',
    '{"v":1,"type":"transfer","id":"t1","target":{"type":"phone","number":"+34 600"}}',
    `{"v":1,"type":"clear","padding":"${'x'.repeat(9_000)}"}`,
  ])('ignores %s', (text) => {
    expect(parseConnectorMessage(text)).toBeUndefined();
  });
});

describe('a call on its connector', () => {
  it('says who and what the call is, when it is answered and how it ends', async () => {
    const { place, voip, manager } = await setup();
    const { call, socket } = await place();
    const sessionId = new URL(socket.url).searchParams.get('callId');
    expect(sessionId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(socket.messages).toEqual([
      {
        v: 1,
        type: 'start',
        instance: 'instance-1',
        instanceName: 'support',
        sessionId,
        direction: 'outgoing',
        audio: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      },
    ]);
    call.move('ringing');
    expect(socket.messages).toHaveLength(1);
    call.move('active');
    expect(socket.messages[1]).toEqual({ v: 1, type: 'answered', callId: CALL_ID });
    call.move('ended', { by: 'peer', reason: 'terminate' });
    expect(socket.messages[2]).toEqual({ v: 1, type: 'ended', by: 'peer', reason: 'terminate' });
    expect(socket.close).toHaveBeenCalledOnce();
    expect(voip.status(CALL_ID)).toMatchObject({ bridge: { sessionId, connected: false, closed: 'call ended' } });
    expect(manager.place).toHaveBeenCalledOnce();
  });

  it('tells who the other person is only if the instance allows it, and only a confirmed number', async () => {
    const confirmedNumber = vi.fn(async (): Promise<string | undefined> => NUMBER);
    const { voip, manager, sockets } = await setup({ confirmedNumber }, { connector: { sharePeer: true } });
    ring(manager);
    const accepting = voip.accept(CALL_ID, { bridge: true });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    await accepting;
    expect(sockets[0].messages[0].peer).toEqual({ number: NUMBER, name: 'Ana' });
    expect(sockets[0].url).not.toContain(NUMBER);
    // The caller chose the id of the WhatsApp call, so the session has its own.
    expect(sockets[0].url).not.toContain(CALL_ID);

    const unknown = await setup({ confirmedNumber: async () => undefined }, { connector: { sharePeer: true } });
    ring(unknown.manager);
    const second = unknown.voip.accept(CALL_ID, { bridge: true });
    (await unknown.socket()).open();
    await second;
    expect(unknown.sockets[0].messages[0].peer).toEqual({ name: 'Ana' });
  });

  it('does not dial or answer until the connector is ready, and gives up after the timeout', async () => {
    const { voip, manager, sockets, bridge } = await setup({ bridgeConnectTimeoutMs: 1_000 });
    const { incoming } = ring(manager);
    vi.useFakeTimers();
    const accepting = caught(() => voip.accept(CALL_ID, { bridge: true }));
    await vi.advanceTimersByTimeAsync(999);
    expect(incoming.accept).not.toHaveBeenCalled();
    expect(bridge()).toMatchObject({ connected: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(await accepting).toMatchObject({ status: 503, message: expect.stringContaining('no answer in 1000 ms') });
    expect(sockets[0].close).toHaveBeenCalledOnce();
    // Too late: the session is over.
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(1);
    expect(incoming.accept).not.toHaveBeenCalled();
    expect(incoming.reject).not.toHaveBeenCalled();
    expect(voip.status(CALL_ID)).toMatchObject({ status: 'ringing' });

    const placing = caught(() => voip.place(JID, { bridge: true }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await placing).toMatchObject({ status: 503 });
    expect(manager.place).not.toHaveBeenCalled();
  });

  it('lets the call ring if the connector leaves just before it is answered', async () => {
    const saveCalls = vi.fn(async () => sockets[0].closeFromServer(1001, 'restarting'));
    const settingsStore = {
      read: async () => ({ config: {} }),
      write: vi.fn(),
      saveAttempts: vi.fn(),
      saveCalls,
    };
    const { voip, manager, sockets, socket } = await setup({ settingsStore });
    const { incoming } = ring(manager);
    const accepting = caught(() => voip.accept(CALL_ID, { bridge: true }));
    (await socket()).open();
    expect(await accepting).toMatchObject({ status: 503 });
    expect(incoming.accept).not.toHaveBeenCalled();
    // Somebody can still answer it later.
    saveCalls.mockImplementation(async () => undefined);
    await voip.accept(CALL_ID);
    expect(incoming.accept).toHaveBeenCalledOnce();
  });

  it('stops dialling when the connector leaves or hangs up while the phone rings', async () => {
    for (const leave of [
      (socket: FakeSocket) => socket.closeFromServer(1001, 'restarting'),
      (socket: FakeSocket) => socket.say({ type: 'hangup' }),
    ]) {
      const { place } = await setup();
      const { call, socket } = await place();
      call.move('ringing');
      leave(socket);
      expect(call.hangup).toHaveBeenCalledOnce();
    }
  });

  it('ends the session when somebody picks up the phone while the connector gets ready', async () => {
    const { voip, manager, socket } = await setup();
    const { incoming } = ring(manager);
    const accepting = caught(() => voip.accept(CALL_ID, { bridge: true }));
    const connecting = await socket();
    connecting.open();
    manager.emit('endedElsewhere', CALL_ID, 'accepted');
    await accepting;
    expect(incoming.accept).not.toHaveBeenCalled();
    expect(connecting.close).toHaveBeenCalledOnce();
    expect(connecting.messages.at(-1)).toMatchObject({ type: 'ended', by: 'elsewhere' });
  });

  it('plays the whole greeting of a connector that speaks while the phone rings', async () => {
    const { place, heard, bridge } = await setup();
    const { call, socket } = await place();
    call.move('ringing');
    // It cannot be told from silence that nobody has answered: five seconds of greeting, and then it waits.
    socket.receive(silence(400));
    for (let i = 0; i < 50; i++) socket.receive(voice(100));
    for (let i = 0; i < 300; i++) socket.receive(silence(100));
    expect(heard()).toHaveLength(0);
    call.move('active');
    // The person says hello over it, which is not an interruption.
    for (let i = 0; i < 20; i++) call.receiverStream.write(voice(60));
    await vi.waitFor(() => expect(heard().filter((byte) => byte)).toHaveLength(voice(5_000).length));
    expect(heard().length).toBeLessThan(voice(5_500).length);
    expect(bridge()).toMatchObject({ droppedBytes: 0 });
  });

  it('plays what comes after the answer behind the greeting, with its own limit of three seconds', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000_000);
    cleanups.push(() => now.mockRestore());
    const { place, bridge } = await setup({}, {}, true);
    const { call, socket } = await place();
    for (let i = 0; i < 8; i++) socket.receive(voice(1_000));
    call.move('active');
    for (let i = 0; i < 3; i++) socket.receive(voice(1_000));
    expect(bridge()).toMatchObject({ droppedBytes: 0, receivedBytes: voice(11_000).length });
    socket.receive(voice(1_000));
    expect(bridge().droppedBytes).toBeGreaterThan(voice(600).length);
    socket.say({ type: 'clear' });
    expect(bridge().receivedBytes).toBeLessThan(voice(500).length);
  });

  it('plays a long greeting to the end before a hangup', async () => {
    const { place } = await setup();
    const { call, socket } = await place();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    for (let i = 0; i < 8; i++) socket.receive(voice(1_000));
    call.move('active');
    socket.say({ type: 'hangup' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(call.hangup).toHaveBeenCalledOnce();
  });

  it('keeps no more than ten seconds of early voice', async () => {
    const { place, bridge } = await setup();
    const { socket } = await place();
    for (let i = 0; i < 12; i++) socket.receive(voice(1_000));
    expect(bridge().droppedBytes).toBe(voice(2_000).length);
  });

  it('throws away on clear what has not been heard, before and after the call is answered', async () => {
    const { place, heard, bridge } = await setup();
    const { call, socket } = await place();
    socket.receive(voice(500));
    socket.say({ type: 'clear' });
    call.move('active');
    expect(heard()).toHaveLength(0);
    // Still filling the cushion, so nothing of this has been played.
    socket.receive(voice(100));
    socket.say({ type: 'clear' });
    expect(bridge().droppedBytes).toBe(voice(100).length);
    expect(heard()).toHaveLength(0);
    socket.receive(Buffer.alloc(voice(200).length, 0x22));
    await vi.waitFor(() => expect(heard()).toEqual(Buffer.alloc(voice(200).length, 0x22)));
  });

  it('hangs up on request after playing what was sent, and takes nothing else', async () => {
    const { place, heard, bridge } = await setup();
    const { call, socket } = await place();
    call.move('active');
    socket.receive(voice(300));
    socket.say({ type: 'hangup', reason: `bye ${NUMBER} server-token` });
    socket.receive(Buffer.alloc(voice(300).length, 0x22));
    expect(call.hangup).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(call.hangup).toHaveBeenCalledOnce());
    expect(heard()).toEqual(voice(300));
    expect(bridge().closed).toBe('hung up by the connector: bye …0000 [redacted]');
  });

  it('hides the token and the numbers before cutting the reason to 120 characters', async () => {
    const { place, bridge } = await setup();
    const { socket } = await place();
    socket.say({ type: 'hangup', reason: `+34 600 000 000 ${'x'.repeat(95)}server-token` });
    expect(bridge().closed).toBe(`hung up by the connector: +…0000 ${'x'.repeat(95)}[redacted]`);
  });

  it('lets only one answer take the call, with or without a connector', async () => {
    const limits = { allowedDestinations: [], maxConcurrentCalls: 3 };
    const { voip, manager, socket, sockets } = await setup({}, { limits });
    const { incoming } = ring(manager);
    const accepting = voip.accept(CALL_ID, { bridge: true });
    const ready = await socket();
    expect(await caught(() => voip.accept(CALL_ID))).toMatchObject({ status: 400 });
    expect(await caught(() => voip.accept(CALL_ID, { bridge: true }))).toMatchObject({ status: 400 });
    ready.open();
    await accepting;
    expect(incoming.accept).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(1);
    expect(voip.status()).toMatchObject({ callsLastDay: { answered: 1 } });
  });

  it('hangs up again, and says nothing, if the engine answers a call that was already closed', async () => {
    const { place, voip, speakers } = await setup();
    const { call, socket } = await place();
    call.hangup.mockRejectedValueOnce(new Error('stuck'));
    socket.closeFromServer(1000, 'bye');
    await vi.waitFor(() => expect(voip.status(CALL_ID)).toMatchObject({ endReason: { reason: 'hangup failed' } }));
    call.move('active');
    expect(call.hangup).toHaveBeenCalledTimes(2);
    expect(speakers).toHaveLength(0);
    expect(voip.status(CALL_ID)).toMatchObject({ status: 'ended' });
  });

  it('records the whole greeting from before the answer, and nothing that a clear threw away', async () => {
    const record = async (callMs: number, use: (mix: BridgeRecording) => void) => {
      const output = new PassThrough({ highWaterMark: 1_000_000 });
      vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
      const mix = new BridgeRecording(output);
      try {
        use(mix);
        vi.advanceTimersByTime(callMs);
        mix.end();
      } finally {
        vi.useRealTimers();
      }
      return { dropped: mix.droppedBytes, wav: await buffer(output) };
    };
    const whole = await record(7_000, (mix) => {
      mix.pushGreeting(voice(6_000));
      mix.push('agent', voice(1_000));
    });
    expect(whole.dropped).toBe(0);
    expect(whole.wav).toEqual(voice(7_000));
    // Hanging up in the middle of the greeting: what nobody heard does not make the recording longer.
    const cut = await record(2_000, (mix) => mix.pushGreeting(voice(6_000)));
    expect(cut.wav).toEqual(voice(2_000));
    const cleared = await record(0, (mix) => {
      mix.pushGreeting(voice(6_000));
      mix.clearAgent();
      mix.push('agent', voice(100));
    });
    expect(cleared.wav.length).toBeLessThan(voice(500).length);
  });

  it('leaves a whole recording, as long as the call, when the server stops', async () => {
    const recordingsDir = mkdtempSync(join(tmpdir(), 'voip-connector-'));
    cleanups.push(() => rmSync(recordingsDir, { recursive: true, force: true }));
    const { voip, manager, socket } = await setup({ recordingsDir });
    const placing = voip.place(JID, { bridge: true, record: true });
    const connector = await socket();
    connector.open();
    for (let i = 0; i < 60; i++) connector.receive(voice(100));
    await placing;
    const start = performance.now();
    manager.placed[0].move('active');
    manager.placed[0].receiverStream.write(voice(300));
    await new Promise((resolve) => setTimeout(resolve, 500));
    await voip.close();
    const wav = readFileSync(recordingOf(join(recordingsDir, 'instance-1')));
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    const durationMs = (wav.length - 44) / 32;
    expect(durationMs).toBeGreaterThanOrEqual(400);
    expect(durationMs).toBeLessThanOrEqual(performance.now() - start + 20);
  });

  it('answers that nobody can take a transfer yet and that tones are not available, and the call goes on', async () => {
    const { place } = await setup();
    const { call, socket } = await place();
    const transfer = { type: 'transfer', target: { type: 'phone', number: NUMBER } };
    socket.say({ ...transfer, id: 't1' });
    call.move('active');
    socket.say({ ...transfer, id: 't2' });
    socket.say({ type: 'dtmf', digits: '1' });
    const answers = () => socket.messages.filter(({ type }) => type === 'transfer_status' || type === 'error');
    await vi.waitFor(() => expect(answers()).toHaveLength(3));
    expect(answers()).toEqual(
      expect.arrayContaining([
        { v: 1, type: 'transfer_status', id: 't1', status: 'failed', reason: 'unavailable' },
        { v: 1, type: 'transfer_status', id: 't2', status: 'failed', reason: 'not_allowed' },
        { v: 1, type: 'error', request: 'dtmf', code: 'unavailable' },
      ]),
    );
    expect(call.hangup).not.toHaveBeenCalled();
  });

  it('drops a connector that floods it, with code 4008, and the call ends', async () => {
    for (const flood of [
      (socket: FakeSocket) => socket.say({ type: 'dtmf', digits: '1' }),
      (socket: FakeSocket) => socket.receive(Buffer.alloc(200_000)),
    ]) {
      const { place, bridge } = await setup();
      const { call, socket } = await place();
      call.move('active');
      for (let i = 0; i < 199; i++) flood(socket);
      if (socket.close.mock.calls.length === 0) for (let i = 0; i < 100; i++) flood(socket);
      expect(socket.close).toHaveBeenCalledWith(4008, 'too many messages');
      expect(bridge().closed).toBe('closed for flooding');
      await vi.waitFor(() => expect(call.hangup).toHaveBeenCalledOnce());
    }
  });

  it('says that the call ended when it cannot be dialled', async () => {
    const { voip, manager, socket } = await setup();
    manager.place.mockRejectedValueOnce(new Error('engine failed'));
    const placing = caught(() => voip.place(JID, { bridge: true }));
    (await socket()).open();
    await placing;
    expect((await socket()).messages.at(-1)).toEqual({ v: 1, type: 'ended', by: 'local', reason: 'call not placed' });
  });

  it('counts the messages it does not understand and goes on', async () => {
    const { place, bridge } = await setup();
    const { call, socket } = await place();
    call.move('active');
    socket.say('garbage');
    socket.say({ type: 'from_the_future' });
    socket.emit('message', { data: { a: 'blob' } });
    expect(bridge()).toMatchObject({ ignoredMessages: 3, connected: true });
    expect(call.hangup).not.toHaveBeenCalled();
  });
});

describe('the connector of each instance', () => {
  const store = () => {
    const rows = new Map<string, any>();
    return {
      rows,
      read: async (id: string) => rows.get(id),
      saveAttempts: vi.fn(),
      write: vi.fn(async (id: string, config: unknown, access: object) => void rows.set(id, { config, ...access })),
    };
  };

  it('goes to its own address with its own token, and never gets the token of the server', async () => {
    const own = await setup({}, { connector: { url: OWN_URL, token: 'own-token' } });
    await own.place();
    expect(own.sockets[0].url).toContain('wss://voice.example.test/call?key=provider-key&instance=instance-1');
    expect(own.sockets[0].headers).toEqual({ authorization: 'Bearer own-token' });

    const tokenless = await setup({}, { connector: { url: OWN_URL } });
    await tokenless.place();
    expect(tokenless.sockets[0].headers).toEqual({});

    const fallback = await setup();
    await fallback.place();
    expect(fallback.sockets[0].headers).toEqual({ authorization: 'Bearer server-token' });
  });

  it('never shows the token or the query, and forgets the token when the address changes', async () => {
    const { voip } = await setup({}, { connector: { url: OWN_URL, token: 'own-token' } });
    const connector = () => (voip.status() as any).settings.connector;
    expect(connector()).toEqual({
      source: 'instance',
      url: 'wss://voice.example.test/call',
      tokenSet: true,
      sharePeer: false,
    });
    expect(JSON.stringify(voip.status())).not.toMatch(/own-token|provider-key/);

    voip.setSettings({ connector: { sharePeer: true } });
    expect(connector()).toMatchObject({ tokenSet: true, sharePeer: true });
    voip.setSettings({ connector: { url: 'wss://elsewhere.example.test/' } });
    expect(connector()).toMatchObject({ tokenSet: false });
    voip.setSettings({ connector: { url: '' } });
    expect(connector()).toEqual({ source: 'server', sharePeer: true });
    expect(await caught(() => voip.setSettings({ connector: { token: 'x' } }))).toMatchObject({ status: 400 });
  });

  it('is stored apart from the rest of the settings and survives a restart', async () => {
    const settingsStore = store();
    const options = { settingsStore, connectorAllowedHosts: ['voice.example.test'] };
    const first = await setup(options);
    await first.voip.updateSettings({ bridge: true, connector: { url: OWN_URL, token: 'own-token' } });
    const row = settingsStore.rows.get('instance-1');
    expect(row.connector).toEqual({ url: OWN_URL, token: 'own-token' });
    expect(JSON.stringify(row.config)).not.toMatch(/own-token|connector|limits/);

    const second = await setup({ ...options, bridgeUrl: undefined });
    await second.voip.restoreSettings();
    expect(second.voip.status()).toMatchObject({
      settings: { bridge: true, connector: { source: 'instance', tokenSet: true } },
    });
  });

  it('keeps the settings reachable when the operator takes the host off the list', async () => {
    const settingsStore = store();
    settingsStore.rows.set('instance-1', {
      config: { bridge: true, autoAnswer: true, autoAnswerMode: 'all' },
      connector: { url: 'ws://voice-bridge:8095/' },
    });
    const { voip } = await setup({ settingsStore });
    await voip.restoreSettings();
    expect(voip.autoAnswering).toBe(false);
    expect(voip.status()).toMatchObject({ settings: { bridge: false } });
  });

  it('refuses addresses on the internal network unless the operator allowed the host', async () => {
    const { voip } = await setup({ settingsStore: store(), connectorAllowedHosts: ['voice-bridge:8095'] });
    for (const url of [
      'wss://127.0.0.1/',
      'wss://[::1]/',
      'wss://169.254.169.254/latest',
      'wss://localhost:9000/',
      'ws://voice-bridge:9999/',
      'ws://voice.example.test/',
      'wss://user:pass@voice.example.test/',
      'https://voice.example.test/',
    ]) {
      expect(await caught(() => voip.updateSettings({ connector: { url } })), url).toMatchObject({ status: 400 });
    }
    expect((voip.status() as any).settings.connector.source).toBe('server');
    await voip.updateSettings({ connector: { url: 'ws://voice-bridge:8095/call' } });
    expect((voip.status() as any).settings.connector.source).toBe('instance');
  });

  it('matches allowed hosts with or without port', () => {
    expect(isAllowedConnectorHost('ws://Voice-Bridge:8095/x', ['voice-bridge'])).toBe(true);
    expect(isAllowedConnectorHost('ws://voice-bridge/x', ['voice-bridge:80'])).toBe(true);
    expect(isAllowedConnectorHost('ws://voice-bridge.evil.test/', ['voice-bridge'])).toBe(false);
    expect(isAllowedConnectorHost('ws://voice-bridge:1/', ['voice-bridge:8095'])).toBe(false);
    expect(connectorUrlProblem({ url: 'ws://voice.example.test', trusted: false })).toContain('must be wss://');
  });

  it('checks the address again when it connects', async () => {
    const reached = vi.fn();
    const server = createServer().on('connection', (socket) => {
      reached();
      socket.destroy();
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    cleanups.push(() => server.close());
    const { port } = server.address() as AddressInfo;

    expect(await caught(() => openConnectorSocket(`wss://127.0.0.1:${port}/`, {}, false))).toMatchObject({ status: 400 });
    expect(await caught(() => openConnectorSocket(`wss://localhost:${port}/`, {}, false))).toMatchObject({ status: 400 });
    expect(reached).not.toHaveBeenCalled();
    const socket = await openConnectorSocket(`ws://localhost:${port}/`, {}, true);
    await new Promise<void>((resolve) => socket.addEventListener('close', () => resolve()));
    expect(reached).toHaveBeenCalled();

    // The name moves to the internal network after the first check.
    reached.mockClear();
    vi.mocked(lookup).mockResolvedValueOnce([{ address: '1.1.1.1', family: 4 }] as any);
    const moved = await openConnectorSocket(`ws://localhost:${port}/`, {}, false);
    await new Promise<void>((resolve) => moved.addEventListener('close', () => resolve()));
    expect(reached).not.toHaveBeenCalled();
  });

  it('asks a wss:// connector for HTTP/1.1 only, as a WebSocket needs', async () => {
    let hello: Promise<Buffer[]>;
    const server = createTcpServer((tcp) => {
      tcp.on('error', () => undefined);
      hello = once(tcp, 'data') as Promise<Buffer[]>;
      void hello.then(() => tcp.destroy());
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    cleanups.push(() => server.close());
    const { port } = server.address() as AddressInfo;
    const socket = await openConnectorSocket(`wss://127.0.0.1:${port}/`, {}, true);
    await new Promise<void>((resolve) => socket.addEventListener('close', () => resolve()));
    const [offer] = await hello;
    expect(offer.includes('\x08http/1.1')).toBe(true);
    expect(offer.includes('\x02h2')).toBe(false);
  });

  it('cuts the connection of a connector that never finishes closing', async () => {
    const server = createServer();
    let cut: Promise<unknown>;
    server.on('upgrade', (req, tcp) => {
      const accept = createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      tcp.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      // It reads everything and answers nothing, not even the close.
      tcp.resume().on('error', () => undefined);
      cut = once(tcp, 'end');
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    cleanups.push(() => server.close());
    const { port } = server.address() as AddressInfo;
    const socket = await openConnectorSocket(`ws://127.0.0.1:${port}/`, {}, true);
    await new Promise<void>((resolve) => socket.addEventListener('open', () => resolve()));
    socket.close(1000, 'done');
    const timeout = new Promise((_resolve, reject) => setTimeout(() => reject(new Error('still open')), 4_000));
    await Promise.race([cut, timeout]);
  });
});

describe('who can change the limits', () => {
  it.each([
    ['{"limits":{"allowedDestinations":["*"]}}', true],
    ['{"__proto__":{"limits":{"allowedDestinations":["*"]}}}', true],
    ['{"record":true}', false],
  ])('%s needs the global key: %s', async (body, needed) => {
    const next = vi.fn();
    const request = { body: JSON.parse(body), get: () => 'instance-key' } as any;
    const pass = async () => limitsNeedGlobalKey(request, {} as any, next);
    if (needed) expect(await caught(pass)).toMatchObject({ status: 401 });
    else await pass();
    expect(next).toHaveBeenCalledTimes(needed ? 0 : 1);
  });
});

describe('voice settings schema', () => {
  it.each([
    [{ connector: { url: 'ws://voice-bridge:8095/call', token: 'abc', sharePeer: true } }, true],
    [{ connector: { url: '' } }, true],
    [{ connector: { url: 'http://voice' } }, false],
    [{ connector: { token: 'a b' } }, false],
    [{ connector: { token: 'a\r\nx: y' } }, false],
    [{ limits: { allowedDestinations: ['34600000000', '34*', '*'], maxCallsPerDay: 0 } }, true],
    [{ limits: { allowedDestinations: ['34'] } }, false],
    [{ limits: { allowedDestinations: ['+34*'] } }, false],
    [{ limits: { maxConcurrentCalls: 0 } }, false],
    [{ limits: { unknown: 1 } }, false],
    [{ limits: { transferDestinations: [{ type: 'phone', number: '34600000000' }], maxTransfersPerDay: 0 } }, true],
    [{ limits: { transferDestinations: [{ type: 'whatsapp', number: '*' }] } }, false],
    [{ limits: { transferDestinations: [{ type: 'whatsapp', number: '346*' }] } }, false],
    [{ limits: { transferDestinations: [{ type: 'sip', number: '34600000000' }] } }, false],
    [{ limits: { transferDestinations: ['34600000000'] } }, false],
  ])('%j is valid: %s', (settings, valid) => {
    expect(validate(settings, voipSettingsSchema).valid).toBe(valid);
  });

  it('takes up to 50 numbers that calls can be transferred to', () => {
    const list = (length: number) =>
      Array.from({ length }, (_, i) => ({ type: 'phone', number: String(34600000000 + i) }));
    const valid = (length: number) =>
      validate({ limits: { transferDestinations: list(length) } }, voipSettingsSchema).valid;
    expect([valid(50), valid(51)]).toEqual([true, false]);
  });
});

describe('the example connector, over a real WebSocket', () => {
  async function startExample(env: Record<string, string> = {}) {
    const child = spawn(process.execPath, ['tools/voip-connector-example/connector.mjs'], {
      env: { PATH: process.env.PATH, CONNECTOR_TOKEN: 'example-token', PORT: '0', ...env },
    });
    cleanups.push(() => child.kill());
    let log = '';
    child.stdout.on('data', (chunk) => (log += chunk));
    await vi.waitFor(() => expect(log).toContain('connector on port'), 10_000);
    return { url: `ws://127.0.0.1:${/port (\d+)/.exec(log)[1]}/`, log: () => log };
  }
  const real = { openBridge: undefined, connectorAllowedHosts: ['127.0.0.1'] };

  it('returns the voice of the caller and sees the call end', async () => {
    const example = await startExample();
    const { voip, manager, heard } = await setup(real, { connector: { url: example.url, token: 'example-token' } });
    await voip.place(JID, { bridge: true });
    manager.placed[0].move('active');
    manager.placed[0].receiverStream.write(voice(300));
    await vi.waitFor(() => expect(heard()).toEqual(voice(300)), 5_000);
    manager.placed[0].move('ended', { by: 'peer', reason: 'terminate' });
    await vi.waitFor(() => expect(example.log()).toContain('closed after hearing 9600 bytes'), 5_000);
    expect(example.log()).toMatch(/start outgoing[^]*answered[^]*ended by peer \(terminate\)/);
  });

  it('uses every control message', async () => {
    const example = await startExample({ DEMO_COMMANDS: 'true' });
    const { voip, manager, bridge } = await setup(real, { connector: { url: example.url, token: 'example-token' } });
    await voip.place(JID, { bridge: true });
    manager.placed[0].move('active');
    await vi.waitFor(() => expect(manager.placed[0].hangup).toHaveBeenCalledOnce(), 5_000);
    expect(bridge()).toMatchObject({ ignoredMessages: 0, closed: 'hung up by the connector: demo finished' });
    await vi.waitFor(() => expect(example.log()).toContain('ended by local'), 5_000);
    expect(example.log()).toMatch(/transfer t1 failed not_allowed/);
    expect(example.log()).toMatch(/dtmf unavailable/);
  });

  it('refuses a wrong token, and then the call is not dialled', async () => {
    const example = await startExample();
    const { voip, manager } = await setup(real, { connector: { url: example.url, token: 'wrong' } });
    expect(await caught(() => voip.place(JID, { bridge: true }))).toMatchObject({ status: 503 });
    expect(manager.place).not.toHaveBeenCalled();
  });

  it('goes on after a request with a malformed address', async () => {
    const { url } = await startExample();
    const { port } = new URL(url);
    const client = connectTcp({ host: '127.0.0.1', port: Number(port) });
    cleanups.push(() => client.destroy());
    const headers = ['Host: x', 'Authorization: Bearer example-token', 'Connection: Upgrade', 'Upgrade: websocket'];
    const key = ['Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='];
    client.write(['GET // HTTP/1.1', ...headers, ...key, '', ''].join('\r\n'));
    const [answer] = await once(client, 'data');
    expect(String(answer)).toContain('101');
  });

  it('goes on after messages it cannot understand', async () => {
    const example = await startExample();
    const socket = new WebSocket(example.url, { headers: { authorization: 'Bearer example-token' } });
    cleanups.push(() => socket.terminate());
    await once(socket, 'open');
    for (const text of ['{"v":1,"type":{"toString":1}}', '{"v":1,"type":"start","reason":1}', '{"v":1,"type":"ended","by":{"toString":1}}']) {
      socket.send(text);
    }
    socket.send(voice(20));
    const [echo] = await once(socket, 'message');
    expect(echo).toEqual(voice(20));
  });

  it('closes a refused connection on both sides, even if the other one does not', async () => {
    const { port } = new URL((await startExample()).url);
    const stranger = connectTcp({ host: '127.0.0.1', port: Number(port), allowHalfOpen: true });
    const closed = new Promise<void>((resolve) => stranger.once('error', () => resolve()));
    stranger.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    const [answer] = await once(stranger, 'data');
    expect(String(answer)).toContain('401');
    // Nobody reads this any more, so the system resets the connection.
    const knock = setInterval(() => stranger.write('x'), 50);
    cleanups.push(() => clearInterval(knock), () => stranger.destroy());
    const timeout = new Promise((_resolve, reject) => setTimeout(() => reject(new Error('still open')), 3_000));
    await Promise.race([closed, timeout]);
  });
});
