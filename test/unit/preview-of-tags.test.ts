import { describe, expect, it, vi } from 'vitest';

import { previewOfTags } from '@utils/previewOfTags';

vi.mock('parse5', async (original) => {
  const noTree = () => {
    throw new Error('A tree of the page is not to be built');
  };
  return { ...(await original<typeof import('parse5')>()), parse: noTree, parseFragment: noTree };
});

const URL = 'https://site.example.test/dir/page';
const preview = (html: string, { type = 'text/html', anyPicture = true } = {}) =>
  previewOfTags(html, URL, type, anyPicture);

describe('what a preview shows of a page', () => {
  it.each([
    [
      'the title of the page when the other name is empty',
      '<meta name="og:title" content=""><title>Tab</title>',
      'Tab',
    ],
    ['all the words of the title', '<title> Two  words\n</title>', ' Two  words\n'],
    ['only the title of the head', '<title>Tab</title><p>text</p><title>Another</title>', 'Tab'],
    ['no title that comes after a text', 'text<title>Tab</title>', ''],
    [
      'the title for previews',
      '<title>Tab</title><meta name="og:title" content="B"><meta property="og:title" content="A">',
      'A',
    ],
    ['the one with another attribute', '<title>Tab</title><meta name="og:title" content="B">', 'B'],
    ['the one of the page when the other is empty', '<meta property="og:title" content=""><title>Tab</title>', 'Tab'],
    [
      'the characters written as entities',
      '<meta property="og:title" content="Caf&eacute; &amp; t&#233; &#x1F600;">',
      'Café & té 😀',
    ],
    ['and in the title of the page', '<title>Ca&ntilde;a &lt;1&gt;</title>', 'Caña <1>'],
    ['any way to write the tag', "<META content='A > B' PROPERTY=og:title />", 'A > B'],
  ])('takes %s', (_name, html, title) => {
    expect(preview(html).title).toBe(title);
  });

  it('takes the description of the page before the one for previews', () => {
    const social = '<meta property="og:description" content="social">';
    expect(preview(`${social}<meta name="description" content="page">`).description).toBe('page');
    expect(preview(`${social}<meta name="Description" content="Page">`).description).toBe('Page');
    expect(preview(social).description).toBe('social');
    expect(preview('<title>Tab</title>').description).toBeUndefined();
  });

  it('takes the picture for previews, then the one of its link, then the ones of the page', () => {
    const images = '<img src="/1.png"><img src="/1.png"><img alt="none"><img src="2.png">';
    const link = '<link rel="IMAGE_SRC" href="//cdn.example.test/l.png">';
    const meta = '<meta property="og:image" content="m.png?a=1&amp;b=2">';
    const site = 'https://site.example.test';

    expect(preview(images + link + meta).images).toEqual([`${site}/dir/m.png?a=1&b=2`]);
    expect(preview(images + link).images).toEqual(['https://cdn.example.test/l.png']);
    expect(preview(images).images).toEqual([`${site}/1.png`, `${site}/dir/2.png`]);
    expect(preview(images + link, { anyPicture: false }).images).toEqual([]);
  });

  it('fails when the address of its picture is not valid', () => {
    expect(() => preview('<meta property="og:image" content="http://">')).toThrow();
  });

  it('does not depend on how many tags a badly written one opens', () => {
    const tag = `<meta a"${'<div>'.repeat(800)}">`;
    expect(preview(`<title>Tab</title>${tag.repeat(100)}<img src="/1.png">`)).toMatchObject({
      title: 'Tab',
      images: ['https://site.example.test/1.png'],
    });
  });

  it.each([
    ['image/png', undefined],
    ['video/mp4', undefined],
    ['audio/ogg; codecs=opus', undefined],
    ['application/pdf', undefined],
    ['text/html; charset=utf-8', 'Tab'],
    ['unknown', 'Tab'],
  ])('of %s gives the title %j', (type, title) => {
    expect(preview('<title>Tab</title>', { type }).title).toBe(title);
  });
});
