// The sound of a call, on the audio thread: the microphone as YapYeti wants it (s16le, 16 kHz, mono), and what comes
// from the call at the rate of the sound card.
const RATE = 16_000;
const BLOCK = 640; // 40 ms
const START_MS = 120; // what waits before it starts to sound, to hide the stalls of the network
const MAX_MS = 500; // past this, the oldest is lost: better a cut than a conversation that is always late

const divisor = (a, b) => (b ? divisor(b, a % b) : a);

/** Changes the rate of a sound that comes in pieces. A filter takes out what does not fit in the lower of the two. */
export class Resampler {
  #rest = new Float32Array(0);
  #next = 0;
  #phase = 0;

  constructor(from, to) {
    const common = divisor(from, to);
    this.up = to / common;
    this.down = from / common;
    const pass = Math.min(1, to / from) * 0.92;
    this.half = Math.ceil(16 / pass);
    this.filters = Array.from({ length: this.up }, (_, phase) => this.#filter(phase / this.up, pass));
  }

  #filter(offset, pass) {
    const weights = Float64Array.from({ length: this.half * 2 }, (_, i) => {
      const x = i - this.half + 1 - offset;
      const at = (Math.PI * x) / this.half;
      const window = Math.abs(x) >= this.half ? 0 : 0.42 + 0.5 * Math.cos(at) + 0.08 * Math.cos(2 * at);
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x * pass) / (Math.PI * x * pass);
      return sinc * window;
    });
    const sum = weights.reduce((total, weight) => total + weight, 0);
    return Float32Array.from(weights, (weight) => weight / sum);
  }

  process(piece) {
    const data = new Float32Array(this.#rest.length + piece.length);
    data.set(this.#rest);
    data.set(piece, this.#rest.length);
    const out = [];
    while (this.#next + this.half * 2 <= data.length) {
      const filter = this.filters[this.#phase];
      let sum = 0;
      for (let i = 0; i < filter.length; i++) sum += data[this.#next + i] * filter[i];
      out.push(sum);
      this.#phase += this.down;
      this.#next += Math.floor(this.#phase / this.up);
      this.#phase %= this.up;
    }
    const used = Math.min(this.#next, data.length);
    this.#rest = data.slice(used);
    this.#next -= used;
    return out;
  }
}

class Microphone extends AudioWorkletProcessor {
  #resampler = new Resampler(sampleRate, RATE);
  #block = new Int16Array(BLOCK);
  #filled = 0;
  #on = true;

  constructor() {
    super();
    this.port.onmessage = () => (this.#on = false);
  }

  process([[samples]], [[output]]) {
    // Without samples it sends silence: the service takes a page that sends nothing for one that is gone.
    for (const sample of this.#resampler.process(samples ?? new Float32Array(output.length))) {
      this.#block[this.#filled++] = Math.max(-1, Math.min(1, sample)) * 32_767;
      if (this.#filled < BLOCK) continue;
      this.port.postMessage(this.#block.buffer, [this.#block.buffer]);
      this.#block = new Int16Array(BLOCK);
      this.#filled = 0;
    }
    return this.#on;
  }
}

class Speaker extends AudioWorkletProcessor {
  #resampler = new Resampler(RATE, sampleRate);
  #pieces = [];
  #waiting = 0; // samples
  #at = 0; // in the first piece
  #sounding = false;
  #on = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.#on = false;
      else this.#add(Float32Array.from(new Int16Array(data), (sample) => sample / 32_768));
    };
  }

  #add(samples) {
    const piece = this.#resampler.process(samples);
    this.#pieces.push(piece);
    this.#waiting += piece.length;
    if (this.#waiting <= (MAX_MS * sampleRate) / 1_000) return;
    while (this.#waiting > (START_MS * sampleRate) / 1_000 && this.#pieces.length > 1) this.#dropPiece();
  }

  #dropPiece() {
    this.#waiting -= this.#pieces.shift().length - this.#at;
    this.#at = 0;
  }

  process(_inputs, [[output]]) {
    if (!this.#sounding) this.#sounding = this.#waiting >= (START_MS * sampleRate) / 1_000;
    for (let i = 0; this.#sounding && i < output.length; i++) {
      while (this.#pieces.length && this.#at >= this.#pieces[0].length) this.#dropPiece();
      this.#sounding = this.#pieces.length > 0;
      if (!this.#sounding) break;
      output[i] = this.#pieces[0][this.#at++];
      this.#waiting--;
    }
    return this.#on;
  }
}

registerProcessor('microphone', Microphone);
registerProcessor('speaker', Speaker);
