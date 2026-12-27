// The least to paint a page. Everything goes in as text: here there is no way to turn a message into HTML.
const SVG = 'http://www.w3.org/2000/svg';

export const at = (id) => document.getElementById(id);
/** What has a `key`, to put the focus on it. */
export const byKey = (key) => document.querySelector(`[data-key="${CSS.escape(key)}"]`);

const isThere = (child) => child !== undefined && child !== null && child !== false && child !== '';

/** `h('button', { class: 'go', onclick }, 'Send')`. The children that are not there are left out. */
export function h(tag, props, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'value') element.value = value;
    else if (name === 'key') element.dataset.key = value;
    else element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter(isThere));
  return element;
}

export const button = (key, name, className, onclick, more) =>
  h('button', { type: 'button', key, class: className, onclick, ...more }, name);

/** A link to another place, in another tab. Only to the web: the rest is text. */
export function link(href, name, more) {
  if (!URL.canParse(href) || !['https:', 'http:'].includes(new URL(href).protocol)) return name;
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer nofollow', ...more }, name);
}

const LINES = {
  back: 'M15 4 7 12l8 8',
  close: 'M6 6l12 12M18 6 6 18',
  down: 'M5 9l7 7 7-7',
  up: 'M5 15l7-7 7 7',
};
export function icon(name, size = 24) {
  const svg = document.createElementNS(SVG, 'svg');
  const line = document.createElementNS(SVG, 'path');
  const look = { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor' };
  for (const [key, value] of Object.entries({ ...look, 'stroke-width': 2, 'aria-hidden': 'true' }))
    svg.setAttribute(key, value);
  line.setAttribute('d', LINES[name]);
  svg.append(line);
  return svg;
}

/** Runs something that changes what is inside, and leaves the focus and the cursor where they were. */
function keepFocus(root, change) {
  const active = root.contains(document.activeElement) ? document.activeElement : undefined;
  const key = active?.dataset.key;
  const cursor = active?.selectionStart;
  change();
  if (!key || document.activeElement === active) return;
  const next = root.querySelector(`[data-key="${CSS.escape(key)}"]`);
  next?.focus({ preventScroll: true });
  if (next && Number.isInteger(cursor)) next.setSelectionRange(cursor, cursor);
}

const painted = new WeakMap();
/** Changes what is inside, if `sign` says that it is another thing. For what is small. */
export function paint(root, sign, make) {
  const said = JSON.stringify(sign);
  if (painted.get(root) === said) return;
  painted.set(root, said);
  keepFocus(root, () => root.replaceChildren(...[make()].flat(Infinity).filter(isThere)));
}

const lists = new WeakMap();
/**
 * Puts a list on the page and touches only what changed: what somebody is hearing goes on, and a thousand chats do not stop
 * the page. Each item is `{ key, sign, make }`; `make` gets the element that there was, which it can give back changed.
 */
export function sync(root, items) {
  const before = lists.get(root) ?? new Map();
  const now = new Map();
  for (const { key, sign, make } of items) {
    const known = before.get(key);
    now.set(key, known?.sign === sign ? known : { sign, element: make(known?.element) });
  }
  lists.set(root, now);
  const wanted = new Set([...now.values()].map(({ element }) => element));
  keepFocus(root, () => {
    for (const element of [...root.children]) if (!wanted.has(element)) element.remove();
    let cursor = root.firstElementChild;
    for (const element of wanted) {
      if (element === cursor) cursor = cursor.nextElementSibling;
      else root.insertBefore(element, cursor);
    }
  });
}

/** Changes a list without moving what is being read, whatever comes or goes above. */
export function keepPlace(box, list, change) {
  const top = box.getBoundingClientRect().top;
  const placeOf = (element) => element.getBoundingClientRect().top - top;
  const seen = [];
  for (const element of list.children) {
    const place = placeOf(element);
    if (place > box.clientHeight) break;
    if (place + element.offsetHeight > 0) seen.push([element, place]);
  }
  const { scrollTop } = box;
  change();
  // The one that somebody reads can be the one that moved, so it is what most of them say.
  const moves = seen.filter(([element]) => element.isConnected).map(([element, place]) => placeOf(element) - place);
  const middle = moves.sort((a, b) => a - b)[Math.floor(moves.length / 2)] ?? 0;
  if (middle) box.scrollTop += middle;
  else if (box.scrollTop !== scrollTop) box.scrollTop = scrollTop;
}

/** What has to be heard without moving the focus. */
export function say(text) {
  const line = h('p', null, text);
  at('say').append(line);
  setTimeout(() => line.remove(), 15_000);
}
export const hush = () => at('say').replaceChildren();
