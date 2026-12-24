import { PassThrough } from 'stream';
import { expect, vi } from 'vitest';

import { CallSlots } from '@api/integrations/channel/whatsapp/voip/call-limits';
import { VoipCallService } from '@api/integrations/channel/whatsapp/voip/voip.service';
import { FakeCall, FakeManager, FakeSocket } from './voip-fakes';

/** An instance with one call to transfer: A is the person, B the one who takes the call. */
export const A = '34600000000';
export const B = '34600000001';
/** Somebody else who can take calls. */
export const C = '34600000003';
export const STRANGER = '34600000002';
export const OWN = '34600000009';
export const jid = (number: string) => `${number}@s.whatsapp.net`;

/** Milliseconds of loud call audio. Each voice has its own value, so what is heard says who spoke. */
export const voice = (ms: number, value = 0x11) => Buffer.alloc(ms * 32, value);

class FakePlayer {
  /** What it has been given since it last changed its source, and before. */
  heard = Buffer.alloc(0);
  readonly play = vi.fn();
  readonly stop = vi.fn();
}

export async function transferSetup(options: Record<string, unknown> = {}, limits: Record<string, unknown> = {}) {
  const manager = new FakeManager();
  const sockets: FakeSocket[] = [];
  const emitted: any[] = [];
  const players: FakePlayer[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const voip = new VoipCallService({
    enabled: true,
    recordingsDir: '/nonexistent',
    maxCallSeconds: 300,
    ffmpegPath: 'ffmpeg',
    instanceId: () => 'instance-1',
    ownNumber: () => OWN,
    loadBackend: async () =>
      ({
        createCallManager: () => manager,
        createAudioPlayer: () => {
          const player = new FakePlayer();
          player.play.mockImplementation((resource) => (resource.player = player));
          players.push(player);
          return player;
        },
        createPcmResource: (pcm: PassThrough) => {
          // It plays what it is given at once.
          const resource: any = { playbackDuration: 0 };
          pcm.on('data', (chunk: Buffer) => {
            resource.playbackDuration += chunk.length / 32;
            resource.player.heard = Buffer.concat([resource.player.heard, chunk]);
          });
          return resource;
        },
      }) as any,
    emit: (event, data) => emitted.push(JSON.parse(JSON.stringify({ event, ...data }))),
    logger,
    callSlots: new CallSlots(),
    bridgeUrl: 'ws://bridge:8095/call',
    openBridge: (url: string, headers: Record<string, string>) => {
      const socket = new FakeSocket(url, headers);
      sockets.push(socket);
      queueMicrotask(() => socket.open());
      return socket;
    },
    transcode: () => new PassThrough(),
    ...options,
  });
  const both = [
    { type: 'phone', number: B },
    { type: 'whatsapp', number: B },
    { type: 'whatsapp', number: C },
  ];
  voip.setSettings({ limits: { allowedDestinations: ['*'], transferDestinations: both, ...limits } as any });
  voip.attach({});
  await vi.waitFor(() => expect(voip.connected).toBe(true));

  /** A call that A has answered, with its connector unless told otherwise. */
  const active = async (callOptions: Record<string, unknown> = { bridge: true }) => {
    await voip.place(jid(A), callOptions);
    const call = manager.placed.at(-1);
    call.move('active');
    const socket = sockets.at(-1);
    return { call, socket, id: call.id };
  };
  const view = (id: string) => voip.status(id) as any;
  const notices = () => emitted.filter(({ event }) => event === 'voip.transfer');
  /** What the call was given to play, whoever spoke. */
  const heardBy = (call: FakeCall) => (call.subscribe.mock.calls[0]?.[0] as FakePlayer)?.heard ?? Buffer.alloc(0);
  const said = (socket: FakeSocket, type: string) => socket.messages.filter((message) => message.type === type);
  const statuses = (socket: FakeSocket) => said(socket, 'transfer_status').map(({ id, status, reason }) => [id, status, reason]);
  return { voip, manager, sockets, emitted, players, logger, active, view, notices, heardBy, said, statuses };
}
