/**
 * The parts of a text, with `href` in the ones that are an address of the web. Nothing else is a link: `javascript:` would
 * run in the page, and others open programs of whoever reads.
 */
export function partsOf(text) {
  return text.split(/(https?:\/\/[^\s<>"'`]+)/i).map((part, at) => {
    if (at % 2 === 0 || !URL.canParse(part)) return { text: part };
    const { username, password, href } = new URL(part);
    // `https://bank.example@other.example` goes to the second one, and looks like the first.
    return username || password ? { text: part } : { text: part, href };
  });
}
