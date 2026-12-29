// What goes through the line of a call, which is a WebSocket (RFC 6455) that the panel only passes on. The voice is not looked
// at, and nothing is kept: it finds the texts, which are few and short.
const TEXT = 1;
const MAX_TEXT_BYTES = 4_096;

/** The frames of one side, in the pieces in which the network brings them. */
export class Frames {
  /** How many texts have begun. */
  texts = 0;
  #onText;
  #head = [];
  #left = 0;
  #text;

  /** `onText(text)` takes the ones of the phone. The ones of a browser are masked, and it is enough to count them. */
  constructor(onText) {
    this.#onText = onText;
  }

  read(chunk) {
    for (let at = 0; at < chunk.length; ) {
      if (this.#left) {
        const piece = chunk.subarray(at, at + this.#left);
        at += piece.length;
        this.#left -= piece.length;
        this.#text?.push(piece);
        if (!this.#left) this.#end();
      } else {
        this.#head.push(chunk[at++]);
        this.#begin();
      }
    }
  }

  /** The head says in its second byte how long it is: with the length apart if it is long, and with the mask of a browser. */
  #begin() {
    const [first, second] = this.#head;
    const short = second & 0x7f;
    const apart = { 126: 2, 127: 8 }[short] ?? 0;
    if (this.#head.length < 2 + apart + (second & 0x80 ? 4 : 0)) return;
    this.#left = apart ? this.#head.slice(2, 2 + apart).reduce((sum, byte) => sum * 256 + byte, 0) : short;
    this.#head = [];
    if ((first & 0x0f) !== TEXT) return;
    this.texts++;
    this.#text = this.#onText && this.#left <= MAX_TEXT_BYTES ? [] : undefined;
    if (!this.#left) this.#end();
  }

  #end() {
    const text = this.#text;
    this.#text = undefined;
    if (text) this.#onText(Buffer.concat(text).toString());
  }
}
