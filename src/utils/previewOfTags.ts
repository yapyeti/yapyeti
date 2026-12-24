import { type Token, Tokenizer, TokenizerMode } from 'parse5';

export type LinkPreview = { title?: string; description?: string; images?: string[] };

type Tag = { name: string; isInHead: boolean; text: string; attributes: Record<string, string> };

const PREVIEW_TAGS = ['meta', 'title', 'link', 'img'];
const PREVIEW_ATTRIBUTES = ['property', 'name', 'content', 'rel', 'href', 'src'];

/** What can come before the body. Any other tag, or a text, starts it. */
const HEAD_TAGS = ['html', 'head', 'base', 'link', 'meta', 'noscript', 'script', 'style', 'template', 'title'];

/** The tags of a preview, one after another. No tree is built, so the cost only depends on the size of the text. */
function tagsOf(html: string): Tag[] {
  const tags: Tag[] = [];
  let isInHead = true;
  let title: Tag | undefined;

  const ignore = () => undefined;
  const tokenizer = new Tokenizer(
    {},
    {
      onStartTag({ tagName, attrs }: Token.TagToken) {
        if (!HEAD_TAGS.includes(tagName)) isInHead = false;
        if (!PREVIEW_TAGS.includes(tagName)) return;

        const used = attrs.filter(({ name }) => PREVIEW_ATTRIBUTES.includes(name));
        const attributes = Object.fromEntries(used.map(({ name, value }) => [name, value]));
        const tag = { name: tagName, isInHead, text: '', attributes };
        tags.push(tag);
        if (tagName !== 'title') return;
        title = tag;
        tokenizer.state = TokenizerMode.RCDATA;
      },
      onEndTag({ tagName }: Token.TagToken) {
        if (tagName === 'title') title = undefined;
      },
      onCharacter({ chars }: Token.CharacterToken) {
        if (title) title.text += chars;
        else isInHead = false;
      },
      onWhitespaceCharacter({ chars }: Token.CharacterToken) {
        if (title) title.text += chars;
      },
      onNullCharacter: ignore,
      onComment: ignore,
      onDoctype: ignore,
      onEof: ignore,
    },
  );
  tokenizer.write(html, true);

  return tags;
}

/** The content of the first `<meta>` with that name. An empty one counts as if there was none. */
function metaContent(tags: Tag[], ...options: [attribute: 'property' | 'name', value: string][]): string | undefined {
  let content: string | undefined;
  for (const [attribute, value] of options) {
    content = tags.find((tag) => tag.name === 'meta' && tag.attributes[attribute] === value)?.attributes.content;
    if (content) break;
  }
  return content;
}

function pictures(tags: Tag[], anyPicture: boolean): string[] {
  const metas = (attribute: string) =>
    tags.filter((tag) => tag.name === 'meta' && tag.attributes[attribute] === 'og:image');
  const byProperty = metas('property');
  const preferred = (byProperty.length ? byProperty : metas('name')).map((tag) => tag.attributes.content);
  if (preferred.some(Boolean) || !anyPicture) return preferred;

  const link = tags.find((tag) => tag.name === 'link' && tag.attributes.rel?.toLowerCase() === 'image_src');
  if (link?.attributes.href) return [link.attributes.href];

  return [...new Set(tags.filter((tag) => tag.name === 'img').map((tag) => tag.attributes.src))];
}

/**
 * What a preview shows of a page, from the few tags that `fetchLinkPreview` chooses.
 * It fails when the address of a picture is not valid.
 */
export function previewOfTags(html: string, url: string, contentType: string, anyPicture: boolean): LinkPreview {
  const type = contentType.split(';')[0];
  const isFile = /(?:image|audio|video)\//i.test(type) || (/application\//i.test(type) && !/text\//i.test(type));
  if (isFile) return {};

  const tags = tagsOf(html);
  const titles = tags.filter((tag) => tag.name === 'title' && tag.isInHead);

  return {
    title:
      metaContent(tags, ['property', 'og:title'], ['name', 'og:title']) || titles.map((title) => title.text).join(''),
    description: metaContent(tags, ['name', 'description'], ['name', 'Description'], ['property', 'og:description']),
    images: pictures(tags, anyPicture)
      .filter(Boolean)
      .map((address) => new URL(address, url).href),
  };
}
