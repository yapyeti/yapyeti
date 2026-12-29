import { describe, expect, it } from 'vitest';
import { Sender } from 'ws';

// How the panel finds the texts in the line of a call, which only goes through it.

const { Frames } = await import(`${process.cwd()}/tools/web-panel/frames.mjs`);

/** As the library of the phone writes it. A browser masks what it sends. */
const frame = (data: string | Buffer, mask = false) =>
  Buffer.concat(
    Sender.frame(Buffer.from(data), {
      fin: true,
      rsv1: false,
      opcode: typeof data === 'string' ? 1 : 2,
      mask,
      readOnly: true,
    }) as Buffer[],
  );
const voice = (bytes: number) => Buffer.alloc(bytes, 0x81); // as the start of a text
const said = ['{"type":"call"}', '', 'ñ'.repeat(100), 'x'.repeat(4_000)];

describe('the texts among the voice', () => {
  it.each([1, 2, 7, 1_000, 1_000_000])('are found whole in pieces of %i bytes', (size) => {
    const all = Buffer.concat([
      frame(voice(1_280)),
      ...said.flatMap((text) => [frame(text), frame(voice(100)), frame(voice(70_000)), frame(voice(0))]),
    ]);
    const heard: string[] = [];
    const frames = new Frames((text: string) => heard.push(text));
    for (let at = 0; at < all.length; at += size) frames.read(all.subarray(at, at + size));
    expect(heard).toEqual(said);
    expect(frames.texts).toBe(said.length);
  });

  it('are counted when they begin, also masked and too long to be kept', () => {
    const frames = new Frames();
    frames.read(Buffer.concat([frame(voice(1_280), true), frame('{"type":"hangup"}', true)]));
    expect(frames.texts).toBe(1);
    frames.read(frame('x'.repeat(100_000), true).subarray(0, 20));
    expect(frames.texts).toBe(2);
    const heard: string[] = [];
    new Frames((text: string) => heard.push(text)).read(Buffer.concat([frame('x'.repeat(5_000)), frame('short')]));
    expect(heard).toEqual(['short']);
  });
});
