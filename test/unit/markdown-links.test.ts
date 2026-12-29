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
    ['open brackets', '['.repeat(500_000) + ']('.repeat(500_000), 0],
    ['one per line', '[a](\n'.repeat(300_000), 0],
    ['good links', '![a](b.jpg) '.repeat(100_000), 100_000],
  ])('reads a long answer at once: %s', (_case, text, count) => {
    // Of the processor, and only of the reading: the clock also counts what the machine does for others.
    const before = process.cpuUsage();
    const links = [...markdownLinks(text)];
    const took = process.cpuUsage(before).user / 1000;
    expect(links).toHaveLength(count);
    // It takes some 30 ms at most. What reads the rest of the text again for each piece takes over a second.
    expect(took).toBeLessThan(500);
  });
});
