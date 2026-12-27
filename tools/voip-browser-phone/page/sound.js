// The microphone, the voice of the other person, and the tones of a phone.
const MICROPHONE = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};
// Seconds: when each beep starts and stops, and when it all starts again.
const TONES = {
  ring: { hz: [440, 554], beeps: [[0, 0.4], [0.6, 1]], every: 3, volume: 0.12 },
  ringback: { hz: [425], beeps: [[0, 1]], every: 4, volume: 0.05 },
};

export class Sound {
  #context;
  #ready;
  #tone;
  #call;

  /** `onChange` is called when the browser stops or starts the sound by itself, as with a call of the mobile. */
  constructor(onChange) {
    this.onChange = onChange;
  }

  /** Whether the browser lets the page sound. Before the first click it does not. */
  get isOn() {
    return this.#context?.state === 'running';
  }

  /** From a click, or it stays without sound. */
  async turnOn() {
    if (!this.#context) {
      this.#context = new AudioContext({ latencyHint: 'interactive' });
      this.#context.onstatechange = () => {
        this.wake();
        this.onChange();
      };
      this.#ready = this.#context.audioWorklet.addModule('/worklet.js');
    }
    const context = this.#context;
    // Without a click it waits for ever.
    await Promise.race([this.#context.resume(), new Promise((resolve) => setTimeout(resolve, 500))]);
    try {
      await this.#ready;
    } catch (error) {
      // Kept, it would fail for ever without downloading it again.
      if (this.#context === context) {
        this.tone();
        this.#context = undefined;
        void context.close();
      }
      throw error;
    }
  }

  /** The browser can have stopped it while the page was not seen. Without a click it may not start. */
  wake() {
    if (this.#context && !this.isOn) void this.#context.resume().catch(() => undefined);
  }

  /** Asks for the permission, and leaves the microphone off. */
  async askMicrophone() {
    const stream = await navigator.mediaDevices.getUserMedia(MICROPHONE);
    stream.getTracks().forEach((track) => track.stop());
  }

  /**
   * Opens the microphone. `onVoice` gets blocks of s16le at 16 kHz until `endCall`. It can take long, as when the browser
   * asks: if the call is no longer wanted by then, the microphone is closed again.
   */
  async startCall(onVoice, onLost, isWanted) {
    await this.turnOn();
    const stream = await navigator.mediaDevices.getUserMedia(MICROPHONE);
    if (!isWanted()) return stream.getTracks().forEach((track) => track.stop());
    this.endCall();
    try {
      this.#join(stream, onVoice, onLost);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
  }

  #join(stream, onVoice, onLost) {
    const context = this.#context;
    const [track] = stream.getAudioTracks();
    track.onended = onLost;
    const source = context.createMediaStreamSource(stream);
    const microphone = new AudioWorkletNode(context, 'microphone', { channelCount: 1, channelCountMode: 'explicit' });
    const speaker = new AudioWorkletNode(context, 'speaker', { numberOfInputs: 0, outputChannelCount: [1] });
    microphone.port.onmessage = ({ data }) => onVoice(data);
    // It gives silence. Without a way to the output, the browser would not run it.
    source.connect(microphone).connect(context.destination);
    speaker.connect(context.destination);
    this.#call = { track, source, microphone, speaker };
  }

  play(pcm) {
    this.#call?.speaker.port.postMessage(pcm, [pcm]);
  }

  mute(isMuted) {
    if (this.#call) this.#call.track.enabled = !isMuted;
  }

  endCall() {
    if (!this.#call) return;
    const { track, source, microphone, speaker } = this.#call;
    this.#call = undefined;
    track.onended = null;
    track.stop();
    microphone.port.onmessage = null;
    for (const node of [microphone, speaker]) node.port.postMessage('stop');
    for (const node of [source, microphone, speaker]) node.disconnect();
  }

  /** `ring`, `ringback` or nothing. */
  tone(name) {
    if (this.#tone?.name === name) return;
    clearInterval(this.#tone?.timer);
    this.#tone?.gain.disconnect();
    this.#tone = undefined;
    if (!name || !this.isOn) return;
    const { hz, beeps, every, volume } = TONES[name];
    const gain = this.#context.createGain();
    gain.gain.value = 0;
    gain.connect(this.#context.destination);
    const beep = () => {
      // Stopped, its clock too: all the beeps would come at once when it goes on.
      if (!this.isOn) return;
      const now = this.#context.currentTime + 0.05;
      for (const [from, to] of beeps) {
        // Without the slope each beep starts with a click.
        gain.gain.setTargetAtTime(volume, now + from, 0.01);
        gain.gain.setTargetAtTime(0, now + to, 0.01);
        for (const frequency of hz) {
          const oscillator = new OscillatorNode(this.#context, { frequency });
          oscillator.connect(gain);
          oscillator.start(now + from);
          oscillator.stop(now + to + 0.1);
        }
      }
    };
    beep();
    this.#tone = { name, gain, timer: setInterval(beep, every * 1_000) };
  }
}
