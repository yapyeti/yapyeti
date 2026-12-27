import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The code that runs on the audio thread of the browser, without a browser. */
describe('the sound of the browser phone', () => {
  let Resampler: any;
  beforeAll(async () => {
    vi.stubGlobal('AudioWorkletProcessor', class {});
    vi.stubGlobal('registerProcessor', () => undefined);
    const file = join(process.cwd(), 'tools/voip-browser-phone/page/worklet.js');
    ({ Resampler } = await import(file));
  });

  const tone = (hz: number, rate: number, ms: number) =>
    Float32Array.from({ length: (rate * ms) / 1_000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
  /** In the pieces that the browser gives. */
  const change = (samples: Float32Array, from: number, to: number, piece = 128): number[] => {
    const resampler = new Resampler(from, to);
    const out: number[] = [];
    for (let at = 0; at < samples.length; at += piece) out.push(...resampler.process(samples.subarray(at, at + piece)));
    return out;
  };
  const amplitude = (samples: number[], rate: number, hz: number) => {
    const middle = samples.slice(Math.floor(samples.length / 4), Math.floor((samples.length * 3) / 4));
    const sum = [Math.cos, Math.sin].map((wave) =>
      middle.reduce((total, sample, i) => total + sample * wave((2 * Math.PI * hz * i) / rate), 0),
    );
    return (2 * Math.hypot(...sum)) / middle.length;
  };

  it.each([8_000, 16_000, 44_100, 48_000, 96_000])(
    'keeps the voice between %i Hz and the 16 kHz of YapYeti',
    (rate) => {
      for (const [from, to] of [
        [rate, 16_000],
        [16_000, rate],
      ]) {
        const out = change(tone(1_000, from, 1_000), from, to);
        expect(Math.abs(out.length - to)).toBeLessThan(to * 0.02);
        expect(amplitude(out, to, 1_000)).toBeCloseTo(0.5, 1);
      }
    },
  );

  it('takes out what does not fit in 16 kHz, which would be heard as another sound', () => {
    // 11 kHz would come back as 5 kHz.
    const out = change(tone(11_000, 48_000, 1_000), 48_000, 16_000);
    expect(amplitude(out, 16_000, 5_000)).toBeLessThan(0.001);
  });

  it('gives the same whatever the size of the pieces', () => {
    const samples = tone(700, 44_100, 300);
    const whole = change(samples, 44_100, 16_000, samples.length);
    expect(change(samples, 44_100, 16_000, 7)).toEqual(whole);
  });
});

/** The code of the page that opens the microphone, with a simulated browser. */
describe('the microphone of the browser phone', () => {
  const tracks: any[] = [];
  let isPageThere = true;
  let give: (() => void)[] = [];
  let contexts: any[] = [];
  let sound: any;
  const changed = vi.fn();

  class Node {
    port = { postMessage: vi.fn(), onmessage: null as any };
    connect = (to: any) => to;
    disconnect = vi.fn();
  }
  class Context {
    state = 'suspended';
    destination = {};
    onstatechange: any;
    audioWorklet = {
      addModule: async () => void (await Promise.resolve(), isPageThere || expect.fail('it did not arrive')),
    };
    resume = vi.fn(async () => void (this.state = 'running'));
    close = vi.fn(async () => undefined);
    createMediaStreamSource = () => new Node();
    constructor() {
      contexts.push(this);
    }
  }
  beforeEach(async () => {
    tracks.length = 0;
    [isPageThere, give, contexts] = [true, [], []];
    vi.stubGlobal('AudioContext', Context);
    vi.stubGlobal('AudioWorkletNode', Node);
    // As a browser that asks each time: it waits until the person says yes.
    const getUserMedia = async () => {
      const track = { live: true, enabled: true, stop: () => (track.live = false) };
      await new Promise<void>((resolve) => give.push(resolve));
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const { Sound } = await import(join(process.cwd(), 'tools/voip-browser-phone/page/sound.js'));
    sound = new Sound(changed);
  });
  afterEach(() => vi.unstubAllGlobals());
  const live = () => tracks.filter((track) => track.live);
  const start = (isWanted = () => true) => sound.startCall(vi.fn(), vi.fn(), isWanted);
  const asked = (times: number) => vi.waitFor(() => expect(give).toHaveLength(times));

  it('does not stay on for a call that was hung up while the browser asked', async () => {
    let wanted = 1;
    const first = start(() => wanted === 1);
    await asked(1);
    wanted = 2;
    const second = start(() => wanted === 2);
    await asked(2);
    // In any order.
    give[1]();
    await second;
    give[0]();
    await first;
    expect(live()).toEqual([tracks[0]]);
    sound.mute(true);
    expect(live().every(({ enabled }) => !enabled)).toBe(true);
    sound.endCall();
    expect(live()).toEqual([]);
  });

  it('does not stay on if the sound cannot be joined', async () => {
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        constructor() {
          throw new Error('no');
        }
      },
    );
    const call = start();
    await asked(1);
    give[0]();
    await expect(call).rejects.toThrow('no');
    expect([tracks.length, live().length]).toEqual([1, 0]);
  });

  it('downloads its code again after it failed', async () => {
    isPageThere = false;
    await expect(start()).rejects.toThrow('did not arrive');
    expect(contexts[0].close).toHaveBeenCalled();
    isPageThere = true;
    const call = start();
    await asked(1);
    give[0]();
    await call;
    expect(live()).toHaveLength(1);
  });

  it('turns the sound on again when the browser stopped it, and says so', async () => {
    await sound.turnOn();
    const [context] = contexts;
    context.state = 'interrupted';
    changed.mockClear();
    context.onstatechange();
    expect(changed).toHaveBeenCalled();
    expect(sound.isOn).toBe(true);
  });
});
