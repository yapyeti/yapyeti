import { describe, expect, it } from 'vitest';

import { markdownLinks } from '@utils/markdownLinks';

/** The expression that `markdownLinks` replaces. */
const before = (text: string) =>
  [...text.matchAll(/!?\[(.*?)\]\((.*?)\)/g)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    altText: match[1],
    url: match[2],
  }));

describe('markdownLinks', () => {
  it('finds the same links as before in any short text', () => {
    const parts = ['[', ']', '(', ')', '](', '!', '![', 'a', ' ', '\n', '\r', '\u2028', 'b.jpg'];
    let seed = 7;
    const next = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    let found = 0;
    for (let i = 0; i < 30_000; i++) {
      const text = Array.from({ length: next(14) }, () => parts[next(parts.length)]).join('');
      const expected = before(text);
      expect([...markdownLinks(text)], JSON.stringify(text)).toEqual(expected);
      found += expected.length;
    }
    expect(found).toBeGreaterThan(300);
  });

  it.each([
    ['open brackets', '['.repeat(500_000) + ']('.repeat(500_000)],
    ['one per line', '[a](\n'.repeat(300_000)],
    ['good links', '![a](b.jpg) '.repeat(100_000)],
  ])('reads a long answer at once: %s', (_case, text) => {
    const start = performance.now();
    for (const link of markdownLinks(text)) expect(link.end).toBeGreaterThan(link.start);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
