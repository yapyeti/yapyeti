export type MarkdownLink = { start: number; end: number; altText: string; url: string };

/**
 * The links and images of a text, `[text](address)`, each in one line. It finds the ones of the expression
 * /!?\[(.*?)\]\((.*?)\)/g, and reads the text once.
 */
export function* markdownLinks(text: string): Generator<MarkdownLink> {
  const lineEnd = /[\n\r\u2028\u2029]|$/g;

  for (let from = 0; from < text.length; from = lineEnd.lastIndex) {
    lineEnd.lastIndex = from;
    const end = lineEnd.exec(text).index;
    const line = text.slice(from, end);

    for (let at = 0; ; ) {
      const open = line.indexOf('[', at);
      const middle = open < 0 ? -1 : line.indexOf('](', open + 1);
      const close = middle < 0 ? -1 : line.indexOf(')', middle + 2);
      // Without one of the three from here, no later bracket of the line has them either.
      if (close < 0) break;

      const start = open > at && line[open - 1] === '!' ? open - 1 : open;
      yield {
        start: from + start,
        end: from + close + 1,
        altText: line.slice(open + 1, middle),
        url: line.slice(middle + 2, close),
      };
      at = close + 1;
    }
    lineEnd.lastIndex = end + 1;
  }
}
