/** What ends a line for `.` in an expression. Only `\n` and the end of the text close a field, as they always did. */
const LINE_END = /[\n\r\u2028\u2029]/g;

/**
 * What follows `open`, up to the first of `close`. Without a close, nothing: as /open([\s\S]*?)(?=close)/.
 */
export function between(text: string, open: string, close: string | RegExp): string | undefined {
  const at = text.indexOf(open);
  if (at < 0) return undefined;
  const start = at + open.length;
  const length = typeof close === 'string' ? text.indexOf(close, start) - start : text.slice(start).search(close);
  // If nothing closes the first one, nothing closes the ones behind it either.
  return length < 0 ? undefined : text.slice(start, start + length);
}

/** Every piece that follows `open`, up to the next match of `close`. The last one only counts when `toEnd` is set. */
export function* pieces(text: string, open: string, close: RegExp, toEnd = false): Generator<string> {
  const closing = new RegExp(close.source, 'g');
  for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, closing.lastIndex)) {
    const start = at + open.length;
    closing.lastIndex = start;
    const end = closing.exec(text)?.index ?? (toEnd ? text.length : -1);
    if (end < 0) return;
    yield text.slice(start, end);
    if (end === text.length) return;
    closing.lastIndex = end;
  }
}

/** The value of `name: value`, in its line. The same as /name: (.*?)(?:\n|$)/. */
export function field(text: string, name: string): string | undefined {
  const mark = `${name}: `;
  for (let at = text.indexOf(mark); at >= 0; ) {
    LINE_END.lastIndex = at + mark.length;
    const end = LINE_END.exec(text)?.index ?? text.length;
    if (end === text.length || text[end] === '\n') return text.slice(at + mark.length, end).trim();
    at = text.indexOf(mark, end);
  }
}

/**
 * `~~text~~` with one mark on each side, in one pass. The same as replacing /~~((?!\s)[^\n*]+?(?<!\s))~~/g.
 */
export function singleStrike(text: string): string {
  return text.replace(/[^\n*]+/g, (piece) => {
    const open = /~~(?=\S)/g;
    const close = /(?<!\s)~~/g;
    let done = '';
    let from = 0;
    for (let start = open.exec(piece); start; start = open.exec(piece)) {
      // There is at least one character inside.
      close.lastIndex = start.index + 3;
      const end = close.exec(piece);
      // If nothing closes this one, nothing closes the ones behind it either.
      if (!end) break;
      done += `${piece.slice(from, start.index)}~${piece.slice(start.index + 2, end.index)}~`;
      open.lastIndex = from = end.index + 2;
    }
    return done + piece.slice(from);
  });
}
