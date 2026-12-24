import { EventEmitter } from 'events';
import { createAudioPlayer, createAudioResource, StreamType } from 'baileys-voip';
import { PassThrough, Readable } from 'stream';
import { vi } from 'vitest';

/**
 * Plays an agent's voice through VoipCallService and the real baileys-voip player on a simulated clock, over a
 * connection that stalls, and measures what the caller hears where the player hands its frames to the call.
 */

const BLOCK_MS = 20;
const BLOCK_SAMPLES = 320;
const FRAME_MS = 60;
/** Voiced blocks carry their number as the sample value, so each one can be recognised when it is played. */
const FIRST_VALUE = 1_000;

export interface Scenario {
  seconds: number;
  /** When the connection stops, and for how long, in milliseconds. What was sent meanwhile arrives in a burst. */
  stalls?: { at: number; ms: number }[];
  /** How many times faster than real time a burst arrives. At once by default. */
  burstSpeed?: number;
  /** Whether the agent is speaking at this moment. Phrases of 3 s with pauses of 1 s by default. */
  speaking?: (ms: number) => boolean;
  /** Whether the caller is speaking at this moment. */
  callerSpeaking?: (ms: number) => boolean;
  /** The agent leaves at this moment, as when it hangs up. */
  leavesAt?: number;
  /** The set cushion, as VOIP_BRIDGE_CUSHION_MS. */
  cushionMs?: number;
  /** The player stops taking audio at this moment, as when the call is no longer ready for it. */
  playerStopsAt?: number;
}

export interface Heard {
  lostVoiceBytes: number;
  /** Silences inside a phrase that the agent did not make. */
  cuts: { at: number; ms: number }[];
  /** Short pauses, as in a comma, that came out at least 200 ms longer than the agent made them. */
  stretchedPauses: number;
  /** From the agent speaking to the caller hearing it. */
  meanDelayMs: number;
  maxDelayMs: number;
  /** Moment the last voice was heard. */
  lastVoiceAt: number;
  hangupAt?: number;
  /** Timers of the service still running once the call has ended. */
  timersLeft: number;
  bridge: any;
}

/** Phrases of three seconds, each with a breath of 100 ms in the middle, and pauses of one second. */
export const phrases = (ms: number) => ms % 4_000 < 3_000 && !(ms % 4_000 >= 1_500 && ms % 4_000 < 1_600);

function arrivals(scenario: Scenario): number[] {
  const step = scenario.burstSpeed ? BLOCK_MS / scenario.burstSpeed : 0;
  const times: number[] = [];
  let previous = 0;
  for (let sent = 0; sent < scenario.seconds * 1_000; sent += BLOCK_MS) {
    let at = Math.max(sent, previous + step);
    for (const stall of scenario.stalls ?? []) if (at >= stall.at && at < stall.at + stall.ms) at = stall.at + stall.ms;
    times.push(at);
    previous = at;
  }
  return times;
}

export async function simulate(Service: any, scenario: Scenario): Promise<Heard> {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  try {
    return await run(Service, scenario);
  } finally {
    vi.useRealTimers();
  }
}

async function run(Service: any, scenario: Scenario): Promise<Heard> {
  const start = performance.now();
  const clock = () => performance.now() - start;
  const played: { value: number; at: number }[] = [];
  let hangupAt: number | undefined;
  const voice = new PassThrough();
  const player = createAudioPlayer();
  const call: any = Object.assign(new EventEmitter(), {
    id: 'SIMULATED',
    peer: '34600000000@s.whatsapp.net',
    status: 'active',
    state: { status: 'active' },
    receiver: { subscribe: () => voice },
    stats: () => ({}),
    hangup: async () => {
      hangupAt ??= clock();
      call.status = 'ended';
      call.emit('stateChange', { status: 'active' }, { status: 'ended' });
    },
    subscribe: (player: any) =>
      player.subscribe({
        ready: () => clock() < (scenario.playerStopsAt ?? Infinity),
        writeFrame: (frame: Int16Array) => {
          for (let i = 0; i < frame.length; i += BLOCK_SAMPLES)
            played.push({ value: frame[i], at: clock() + (i / BLOCK_SAMPLES) * BLOCK_MS });
        },
      }),
  });
  const socket: any = Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount: 0,
    binaryType: 'arraybuffer',
    send: () => undefined,
    close: () => undefined,
  });
  socket.addEventListener = (type: string, listener: (event: any) => void) => socket.on(type, listener);

  const service = new Service({
    enabled: true,
    recordingsDir: '/nonexistent',
    maxCallSeconds: 3_600,
    ffmpegPath: 'ffmpeg',
    instanceId: () => 'instance-1',
    loadBackend: async () => ({
      createCallManager: () => Object.assign(new EventEmitter(), { ringing: new Map(), place: async () => call }),
      createAudioPlayer: () => player,
      createPcmResource: (pcm: Readable) => createAudioResource(pcm, { inputType: StreamType.Raw }),
    }),
    emit: () => undefined,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    bridgeUrl: 'ws://bridge:8095/call',
    openBridge: () => socket,
    bridgeCushionMs: scenario.cushionMs,
  });
  service.setSettings({ limits: { allowedDestinations: ['*'] } });
  service.attach({});
  await service.place(call.peer, { bridge: true });

  const speaking = scenario.speaking ?? phrases;
  const times = arrivals(scenario);
  const end = scenario.seconds * 1_000;
  let next = 0;
  // Past the end, what is still waiting is played out.
  for (let now = 0; now < end + 4_000; now += BLOCK_MS) {
    // The agent does not start on the player's own beat.
    await vi.advanceTimersByTimeAsync(start + now + 7 - performance.now());
    for (; next < times.length && times[next] <= now; next++) {
      const sentAt = next * BLOCK_MS;
      if (scenario.leavesAt !== undefined && sentAt >= scenario.leavesAt) break;
      const block = new Int16Array(BLOCK_SAMPLES).fill(speaking(sentAt) ? FIRST_VALUE + next : 0);
      socket.emit('message', { data: block.buffer });
    }
    if (scenario.leavesAt !== undefined && now >= scenario.leavesAt && socket.readyState === 1) {
      const arrived = times[scenario.leavesAt / BLOCK_MS - 1] <= now;
      if (arrived) {
        socket.readyState = 3;
        socket.emit('close', { code: 1000, reason: 'agent left' });
      }
    }
    if (now % FRAME_MS === 0) {
      const caller = Buffer.alloc(FRAME_MS * 32);
      if (scenario.callerSpeaking?.(now)) for (let i = 0; i < caller.length; i += 2) caller.writeInt16LE(5_000, i);
      voice.write(caller);
    }
  }
  const bridge = JSON.parse(JSON.stringify(service.status('SIMULATED').bridge));
  if (call.status !== 'ended') await call.hangup();
  player.stop();
  const timersLeft = vi.getTimerCount();
  return {
    ...measure(scenario, speaking, played),
    hangupAt: scenario.leavesAt === undefined ? undefined : hangupAt,
    timersLeft,
    bridge,
  };
}

function measure(scenario: Scenario, speaking: (ms: number) => boolean, played: { value: number; at: number }[]) {
  const voiced = played
    .filter((block) => block.value >= FIRST_VALUE)
    .map((block) => ({ sentAt: (block.value - FIRST_VALUE) * BLOCK_MS, at: block.at }));
  let sent = 0;
  for (let ms = 0; ms < Math.min(scenario.leavesAt ?? Infinity, scenario.seconds * 1_000); ms += BLOCK_MS)
    if (speaking(ms)) sent++;
  const cuts: Heard['cuts'] = [];
  let stretchedPauses = 0;
  for (let i = 1; i < voiced.length; i++) {
    const [before, after] = [voiced[i - 1], voiced[i]];
    // Anything up to 200 ms apart belongs to the same phrase. Voice that is missing is counted as lost, not here.
    const apart = after.sentAt - before.sentAt;
    const extra = after.at - before.at - apart;
    if (apart > 200 && apart <= 600 && extra >= 200) stretchedPauses++;
    if (apart <= 200 && extra >= BLOCK_MS) cuts.push({ at: Math.round(before.at), ms: Math.round(extra) });
  }
  const delays = voiced.map((block) => block.at - block.sentAt);
  return {
    lostVoiceBytes: (sent - voiced.length) * BLOCK_SAMPLES * 2,
    cuts,
    stretchedPauses,
    meanDelayMs: Math.round(delays.reduce((sum, delay) => sum + delay, 0) / delays.length),
    maxDelayMs: Math.round(Math.max(...delays)),
    lastVoiceAt: Math.round(Math.max(...voiced.map((block) => block.at))),
  };
}

/** Stalls of 0.5 to 0.95 s, as measured between a server and a bridge far away. The first two are inside a phrase. */
export const MEASURED_STALLS = [0.5, 0.95, 0.6, 0.75, 0.52, 0.9, 0.93, 0.7, 0.95, 0.55].map((seconds, i) => ({
  at: 4_700 + i * 3_300,
  ms: seconds * 1_000,
}));

/** Stalls so close together that the link does not catch up between them, as when the relay was held back. */
export const CHAINED_STALLS = [4_300, 5_300, 6_300, 7_300].map((at) => ({ at, ms: 900 }));

/** The six longest stalls measured over the internet in a test of 24 s, in the middle of phrases. */
export const REMOTE_STALLS = [299, 402, 514, 281, 365, 279].map((ms, i) => ({ at: 5_000 + i * 4_000, ms }));

/** An interruption at 9.6 s, in the middle of a phrase, with the connection already stalling. */
export const INTERRUPTED_AT = 9_600;
export const interrupted = (stalls: { at: number; ms: number }[], burstSpeed?: number): Scenario => ({
  seconds: 14,
  stalls,
  burstSpeed,
  speaking: (ms) => ms < INTERRUPTED_AT && (ms >= 4_000 || phrases(ms)),
  callerSpeaking: (ms) => ms >= INTERRUPTED_AT - 500 && ms < INTERRUPTED_AT + 1_500,
});
