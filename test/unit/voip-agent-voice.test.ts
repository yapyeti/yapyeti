import { PassThrough } from 'stream';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { AgentVoice } from '@api/integrations/channel/whatsapp/voip/agent-voice';
import { VoipCallService } from '@api/integrations/channel/whatsapp/voip/voip.service';

import {
  CHAINED_STALLS,
  REMOTE_STALLS,
  interrupted,
  INTERRUPTED_AT,
  MEASURED_STALLS,
  phrases,
  Scenario,
  simulate,
} from '../fixtures/voice-simulator';

const hear = (scenario: Scenario) => simulate(VoipCallService, scenario);

/** The caller hears the player's frame 60 ms after it is complete, whatever the bridge does. */
const PLAYER_DELAY_MS = 60;

describe("the agent's voice over a connection that stalls", () => {
  it('adds no more than 150 ms on a clean connection, and loses and cuts nothing', async () => {
    const heard = await hear({ seconds: 40 });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.cuts).toEqual([]);
    expect(heard.maxDelayMs - PLAYER_DELAY_MS).toBeLessThanOrEqual(150);
    expect(heard.bridge).toMatchObject({ droppedBytes: 0, agentVoice: { lostBytes: 0, stalls: 0, cuts: 0 } });
  });

  it('plays every byte through the measured stalls, and only the first one is heard', async () => {
    const heard = await hear({ seconds: 40, stalls: MEASURED_STALLS });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.cuts).toHaveLength(1);
    expect(heard.cuts[0].at).toBeLessThan(MEASURED_STALLS[0].at + 200);
    expect(heard.bridge).toMatchObject({
      droppedBytes: 0,
      agentVoice: { lostBytes: 0, stalls: MEASURED_STALLS.length, cuts: 1 },
    });
    expect(heard.bridge.agentVoice.maxDelayMs).toBeLessThanOrEqual(1_200);
  });

  it('is ready for a stall of one second after a first one of half a second', async () => {
    const heard = await hear({
      seconds: 12,
      stalls: [
        { at: 4_700, ms: 500 },
        { at: 8_500, ms: 1_000 },
      ],
    });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.cuts).toHaveLength(1);
  });

  it('does not let the caller hear a stall that falls in a pause, nor the ones after it', async () => {
    const heard = await hear({
      seconds: 16,
      stalls: [
        { at: 3_100, ms: 500 },
        { at: 8_500, ms: 950 },
      ],
    });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.cuts).toEqual([]);
  });

  it('grows in the next pause when a stall was longer than the last but was not heard', async () => {
    const heard = await hear({
      seconds: 12,
      stalls: [
        { at: 600, ms: 200 },
        { at: 4_700, ms: 500 },
        { at: 8_500, ms: 950 },
      ],
    });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.cuts).toHaveLength(1);
    expect(heard.cuts[0].at).toBeLessThan(1_000);
  });

  it('does not make a short stall longer than it is', async () => {
    for (const ms of [150, 200, 300]) {
      const heard = await hear({ seconds: 8, stalls: [{ at: 4_700, ms }] });
      expect(heard.lostVoiceBytes).toBe(0);
      expect(heard.cuts.reduce((sum, cut) => sum + cut.ms, 0)).toBeLessThanOrEqual(ms);
    }
  });

  it('does not let the caller hear audio that is a few milliseconds late', async () => {
    const stalls = Array.from({ length: 25 }, (_, i) => ({ at: 700 * (i + 1), ms: 60 }));
    const heard = await hear({ seconds: 20, stalls });
    expect(heard.cuts).toEqual([]);
    expect(heard.maxDelayMs - PLAYER_DELAY_MS).toBeLessThanOrEqual(150);
  });

  it('loses no voice through the measured stalls when the caller is in a noisy place', async () => {
    const heard = await hear({ seconds: 40, stalls: MEASURED_STALLS, callerSpeaking: () => true });
    expect(heard.lostVoiceBytes).toBe(0);
  });

  it('does not cut the agent short for noise on the caller side while the agent goes on speaking', async () => {
    // The delay goes past the cushion, where an interruption would cut it short, and stays under the three seconds.
    const stalls = [6_300, 7_300, 8_300].map((at) => ({ at, ms: 900 }));
    const speaking = (ms: number) => ms >= 4_000 && ms < 14_000;
    const heard = await hear({ seconds: 16, stalls, speaking, callerSpeaking: (ms) => ms < 13_000 });
    expect(heard.bridge.agentVoice.maxDelayMs).toBeGreaterThan(1_500);
    expect(heard.lostVoiceBytes).toBe(0);
  });

  it('hangs up and leaves no timer behind even if the player stops while saying goodbye', async () => {
    const heard = await hear({
      seconds: 8,
      stalls: [{ at: 4_700, ms: 900 }],
      leavesAt: 6_800,
      playerStopsAt: 6_900,
    });
    expect(heard.hangupAt).toBeLessThan(6_800 + 3_600);
    expect(heard.timersLeft).toBe(0);
  });

  it('keeps the voice when stalls pile up, as in the measured call', async () => {
    const heard = await hear({ seconds: 24, stalls: CHAINED_STALLS, burstSpeed: 2 });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.bridge.droppedBytes).toBe(0);
  });

  it('gives the delay back by skipping silence once the connection has been clean for a while', async () => {
    const stalled = { at: 4_700, ms: 900 };
    const heard = await hear({
      seconds: 60,
      stalls: [stalled],
      speaking: (ms) => phrases(ms) && (ms < 8_000 || ms >= 44_000),
    });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.maxDelayMs).toBeGreaterThan(900);
    // The last phrase ends at 59 s.
    expect(heard.lastVoiceAt + 20 - 59_000).toBeLessThanOrEqual(PLAYER_DELAY_MS + 150);
  });

  it('does not leave the caller hearing old voice for longer when interrupting the agent', async () => {
    const old = async (scenario: Scenario) => (await hear(scenario)).lastVoiceAt + 20 - INTERRUPTED_AT;
    expect(await old(interrupted([]))).toBeLessThanOrEqual(150);
    expect(await old(interrupted(MEASURED_STALLS.slice(0, 1)))).toBeLessThanOrEqual(1_200);
    // Several stalls in a row: up to three seconds are waiting, and the caller's voice cuts them short.
    const stalls = [6_300, 7_300, 8_300].map((at) => ({ at, ms: 900 }));
    expect(await old(interrupted(stalls))).toBeLessThanOrEqual(1_300);
  });

  it('counts as accepted only the voice that is not cut short later', async () => {
    const stalls = [6_300, 7_300, 8_300].map((at) => ({ at, ms: 900 }));
    const { bridge, lostVoiceBytes } = await hear(interrupted(stalls));
    expect(lostVoiceBytes).toBeGreaterThan(0);
    expect(bridge.droppedBytes).toBe(lostVoiceBytes);
    expect(bridge.receivedBytes + bridge.droppedBytes).toBe(14_000 * 32);
  });

  it('plays the goodbye to the end before hanging up', async () => {
    const heard = await hear({ seconds: 8, stalls: [{ at: 4_700, ms: 900 }], leavesAt: 7_000 });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.hangupAt).toBeGreaterThanOrEqual(heard.lastVoiceAt + 20);
    expect(heard.hangupAt).toBeLessThan(heard.lastVoiceAt + 500);
    expect(heard.timersLeft).toBe(0);
  });

  it('does not take a pause of this process for a stall of the connection', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const voice = new AgentVoice(() => ({ speaker: new PassThrough(), resource: { playbackDuration: 0 } }));
      const pass = (ms: number) => {
        for (let i = 0; i < ms; i += 20) {
          now += 20;
          vi.advanceTimersByTime(20);
        }
      };
      voice.push(Buffer.alloc(640));
      // Stopped for 300 ms: the clock moves on without a single timer running.
      now += 300;
      voice.push(Buffer.alloc(640));
      expect(voice.stats.stalls).toBe(0);
      now += 300;
      vi.advanceTimersByTime(20);
      voice.push(Buffer.alloc(640));
      expect(voice.stats.stalls).toBe(0);
      pass(300);
      voice.push(Buffer.alloc(640));
      expect(voice.stats.stalls).toBe(1);
      voice.stop();
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("the agent's voice with a set cushion", () => {
  it('hides the stalls measured over the internet, starting every sentence with the cushion and no more', async () => {
    const heard = await hear({ seconds: 28, stalls: REMOTE_STALLS, cushionMs: 600 });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.cuts).toEqual([]);
    expect(heard.meanDelayMs).toBeGreaterThan(540);
    // Neither the stalls nor the sentences add up.
    expect(heard.maxDelayMs).toBeLessThanOrEqual(600 + PLAYER_DELAY_MS);
    expect(heard.bridge.agentVoice).toMatchObject({ cushionMs: 600, cuts: 0, coveredStalls: 6, stalls: 6 });
  });

  it('fills again before going on when it runs out, so that the next stall is not heard', async () => {
    const stalls = [
      { at: 4_700, ms: 700 },
      { at: 6_300, ms: 400 },
    ];
    const heard = await hear({ seconds: 12, stalls, cushionMs: 500 });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.cuts).toHaveLength(1);
    expect(heard.bridge.agentVoice).toMatchObject({ stalls: 2, cuts: 1, coveredStalls: 1 });
  });

  it('does not count as covered a stall that makes a cut longer', async () => {
    const stalls = [
      { at: 4_700, ms: 700 },
      { at: 5_500, ms: 300 },
    ];
    const heard = await hear({ seconds: 8, stalls, burstSpeed: 1.5, cushionMs: 500 });
    expect(heard.bridge.agentVoice).toMatchObject({ stalls: 2, cuts: 1, coveredStalls: 0 });
  });

  it('goes back to the cushion in the first pause after a stall longer than it', async () => {
    const speaking = (ms: number) => phrases(ms) && (ms < 8_000 || ms >= 12_000);
    const heard = await hear({ seconds: 16, stalls: [{ at: 4_700, ms: 1_500 }], speaking, cushionMs: 500 });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.maxDelayMs).toBeGreaterThan(1_300);
    // The last phrase ends at 15 s.
    expect(heard.lastVoiceAt + 20 - 15_000).toBeLessThanOrEqual(500 + PLAYER_DELAY_MS + 40);
  });

  it('counts the cuts that are heard, and only those', async () => {
    for (const cushionMs of [0, 300, 500]) {
      const heard = await hear({ seconds: 28, stalls: REMOTE_STALLS, cushionMs });
      expect(heard.bridge.agentVoice.cuts).toBe(heard.cuts.length);
    }
  });

  it('does not count a cut when the sentence was already over', async () => {
    const heard = await hear({ seconds: 12, stalls: [{ at: 7_060, ms: 900 }], cushionMs: 300 });
    expect(heard.cuts).toEqual([]);
    expect(heard.bridge.agentVoice.cuts).toBe(0);
  });

  it('throws the cushion away when the caller interrupts, with what the player holds', async () => {
    for (const stalls of [[], MEASURED_STALLS.slice(0, 1), [{ at: 8_300, ms: 900 }]]) {
      const heard = await hear({ ...interrupted(stalls), cushionMs: 700 });
      // The agent is known to have stopped after 300 ms of silence.
      expect(heard.lastVoiceAt + 20 - INTERRUPTED_AT).toBeLessThanOrEqual(360);
      const { bridge } = heard;
      expect(bridge.agentVoice.lostBytes).toBe(0);
      // To within the frame that was playing.
      expect(Math.abs(bridge.agentVoice.interruptedBytes - heard.lostVoiceBytes)).toBeLessThanOrEqual(60 * 32);
      expect(bridge.droppedBytes).toBe(bridge.agentVoice.interruptedBytes);
      expect(bridge.receivedBytes + bridge.droppedBytes).toBe(14_000 * 32);
    }
  });

  it('takes a short interruption for one, even with noise before it or once the caller is silent again', async () => {
    const from = INTERRUPTED_AT - 500;
    const short = (ms: number) => ms >= from && ms < from + 540;
    const afterNoise = (ms: number) => short(ms) || (ms < from - 400 && ms % 1_000 < 400);
    const broken = (ms: number) => ms >= from && ms < from + 900 && ms % 240 !== 0;
    for (const callerSpeaking of [short, afterNoise, broken]) {
      const heard = await hear({ ...interrupted([]), cushionMs: 700, callerSpeaking });
      expect(heard.lastVoiceAt + 20 - INTERRUPTED_AT).toBeLessThanOrEqual(360);
    }
  });

  it('starts a single new output for each interruption', async () => {
    const outputs = vi.fn(() => ({ speaker: new PassThrough(), resource: { playbackDuration: 0 } }));
    const voice = new AgentVoice(outputs, 100);
    const loud = Buffer.alloc(1_920, 0x20);
    let now = 1_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      for (let i = 0; i < 100; i++) {
        now += 20;
        if (i % 3 === 0) voice.callerAudio(loud);
        voice.push(i < 40 ? Buffer.alloc(640, 0x20) : Buffer.alloc(640));
      }
      expect(outputs).toHaveBeenCalledTimes(2);
    } finally {
      voice.stop();
      clock.mockRestore();
    }
  });

  it('plays what there is when nothing else comes to fill the cushion', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    try {
      const speaker = new PassThrough();
      const voice = new AgentVoice(() => ({ speaker, resource: { playbackDuration: 0 } }), 500);
      voice.push(Buffer.alloc(1_920, 0x20));
      vi.advanceTimersByTime(1_000);
      expect(speaker.readableLength).toBe(0);
      vi.advanceTimersByTime(600);
      expect(speaker.readableLength).toBe(1_920);
      voice.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('speaks again after an interruption, with the cushion filled', async () => {
    const speaking = (ms: number) => (ms >= 4_000 && ms < INTERRUPTED_AT) || ms >= 12_000;
    const heard = await hear({
      ...interrupted([{ at: 13_000, ms: 500 }]),
      seconds: 16,
      speaking,
      cushionMs: 600,
    });
    expect(heard.cuts).toEqual([]);
    expect(heard.lastVoiceAt + 20).toBeGreaterThanOrEqual(16_000 + 540);
  });

  it('does not take noise, or a short word at the end of a sentence, for an interruption', async () => {
    const noise = await hear({ seconds: 28, cushionMs: 600, callerSpeaking: () => true });
    // The first seconds of a noise can pass for someone cutting in.
    expect(noise.lostVoiceBytes).toBeLessThanOrEqual(600 * 32);
    const word = await hear({
      seconds: 12,
      cushionMs: 600,
      callerSpeaking: (ms) => ms % 4_000 >= 2_800 && ms % 4_000 < 3_160,
    });
    expect(word.lostVoiceBytes).toBe(0);
  });

  it('does not lose words after a comma when the caller speaks over the agent', async () => {
    const speaking = (ms: number) => ms >= 4_000 && ms < 11_000 && !(ms >= 7_000 && ms < 7_260);
    const callerSpeaking = (ms: number) => ms >= 6_500 && ms < 7_300;
    expect((await hear({ seconds: 12, cushionMs: 600, speaking, callerSpeaking })).lostVoiceBytes).toBe(0);
  });

  it('loses no more than what an interruption would when the caller talks over the end of a sentence', async () => {
    const callerSpeaking = (ms: number) => ms >= 6_500 && ms < 7_300;
    const heard = await hear({ seconds: 8, cushionMs: 600, callerSpeaking });
    expect(heard.lostVoiceBytes).toBeLessThanOrEqual(300 * 32);
    expect(heard.bridge.agentVoice.lostBytes).toBe(0);
  });

  it('does not throw away the end of a sentence that the caller begins to answer', async () => {
    const callerSpeaking = (ms: number) => ms % 4_000 >= 3_100 && ms % 4_000 < 3_900;
    expect((await hear({ seconds: 12, cushionMs: 700, callerSpeaking })).lostVoiceBytes).toBe(0);
  });

  it('plays the goodbye to the end even if the caller says goodbye over it', async () => {
    const heard = await hear({ seconds: 8, leavesAt: 7_000, cushionMs: 700, callerSpeaking: (ms) => ms >= 6_300 });
    expect(heard.lostVoiceBytes).toBe(0);
    expect(heard.hangupAt).toBeGreaterThanOrEqual(heard.lastVoiceAt + 20);
    expect(heard.timersLeft).toBe(0);
    // Here the caller has talked for long enough only once the agent is gone.
    const late = await hear({ seconds: 8, leavesAt: 7_300, cushionMs: 900, callerSpeaking: (ms) => ms >= 6_900 });
    expect(late.lostVoiceBytes).toBe(0);
  });
});
