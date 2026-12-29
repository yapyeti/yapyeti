// The sign over the booth: lit if WhatsApp is connected. With the places to go to, and the menu.
import { at, button, byKey, h, icon, link, paint } from './dom.js';
import { languageButtons, logo, theme, themeButton } from './look.js';
import { go } from './routes.js';
import { askToLeave } from './session.js';
import { isOwner, lineName, state, t, update } from './store.js';

const crown = at('crown');

/** Goes to a place that has a title, and puts the focus on it. */
export function visit(view) {
  go({ view, ...(view === 'inbox' && { pane: 'list' }) });
  if (view !== 'inbox') byKey('page-title')?.focus();
}

const then = (work) => () => {
  state.isMenuOpen = false;
  update('crown');
  byKey('menu')?.focus();
  work();
};

function phoneLink(className) {
  const { phone, newTab } = t().menu;
  const href = state.about?.links?.phone;
  if (!href) return null;
  const made = link(href, [phone, h('span', { class: 'unseen' }, ` (${newTab})`)], { class: className });
  return typeof made === 'object' && made instanceof Element ? made : null;
}

function menu() {
  const texts = t().menu;
  const phone = phoneLink('item');
  const item = (key, name, work) => h('li', null, button(key, name, 'item', then(work)));
  return h(
    'ul',
    { id: 'menu', class: 'menu' },
    h(
      'li',
      { class: 'narrow' },
      button(
        'm-inbox',
        texts.inbox,
        'item',
        then(() => visit('inbox')),
      ),
    ),
    phone && h('li', { class: 'narrow' }, phone),
    item('m-connection', texts.connection, () => visit('connection')),
    isOwner() && state.about?.links?.allowed && item('m-calls', texts.calls, () => visit('allowed')),
    item('m-about', texts.about, () => visit('about')),
    languageButtons('item', then).map((one) => h('li', null, one)),
    h('li', null, themeButton('item', then)),
    item('m-out', texts.signOut, askToLeave),
  );
}

export function paintCrown() {
  const { session, isMenuOpen, view, pane, language, about } = state;
  const line = lineName();
  at('app').dataset.light = { connected: 'on', connecting: 'half' }[line] ?? 'off';
  Object.assign(at('app').dataset, { view, pane });
  if (!session) return;
  const { title, menu: texts, line: lines } = t();
  const [short, long] = lines[line];
  const both = (one, other) => [h('span', { class: 'long' }, one), h('span', { class: 'short' }, other)];
  const current = (name) => ({ 'aria-current': view === name && 'page' });
  paint(crown, [session, isMenuOpen, view, language, about?.links?.phone, about?.links?.allowed, line, theme()], () => [
    button('brand', logo(title), 'brand', () => visit('inbox')),
    h(
      'nav',
      { 'aria-label': texts.open },
      button('inbox', texts.inbox, 'link', () => visit('inbox'), current('inbox')),
      phoneLink('link'),
    ),
    button('line', both(long, short), 'line', () => visit('connection'), current('connection')),
    button(
      'menu',
      [...both(session.user, texts.open), icon('down', 16)],
      'opener',
      () => {
        state.isMenuOpen = !state.isMenuOpen;
        update('crown');
      },
      { 'aria-expanded': String(isMenuOpen), 'aria-controls': 'menu', 'aria-label': `${texts.open}: ${session.user}` },
    ),
    isMenuOpen && menu(),
  ]);
}

function closeMenu(hasFocus) {
  if (!state.isMenuOpen) return;
  state.isMenuOpen = false;
  update('crown');
  if (hasFocus) byKey('menu')?.focus();
}
const isMenu = (target) => target.closest('.menu, .opener');
addEventListener('keydown', ({ key }) => key === 'Escape' && closeMenu(true));
addEventListener('pointerdown', ({ target }) => !isMenu(target) && closeMenu());
crown.addEventListener('focusout', ({ relatedTarget }) => relatedTarget && !isMenu(relatedTarget) && closeMenu());
