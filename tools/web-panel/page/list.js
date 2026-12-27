// The list of chats, with its filters.
import { openPane } from './conversation.js';
import { at, button, byKey, h, paint, sync } from './dom.js';
import { loadAll, loadMoreChats } from './load.js';
import { newestFirst, unsentChats } from './changes.js';
import { state, t, update } from './store.js';
import { dayOf, nameOf, plain, problemText, shortDate, summary } from './words.js';

const NEAR_END_PX = 600;

const rows = at('rows');
const list = h('ul');
const under = h('div', { class: 'under' });
rows.append(list, under);

// ---- the filters

const buttons = h('div', { class: 'choices' });
const search = h('input', {
  type: 'search',
  key: 'search',
  name: 'search',
  autocomplete: 'off',
  oninput: () => {
    state.query = search.value;
    update('rows');
    rows.scrollTop = 0;
  },
});
const title = h('h2', { class: 'unseen' });
at('filters').append(title, buttons, search);

function choose(filter) {
  state.filter = filter;
  update('filters', 'rows');
  rows.scrollTop = 0;
}

export function paintFilters() {
  const texts = t().list;
  const unsent = unsentChats().size;
  if (!unsent && state.filter === 'unsent') {
    state.filter = 'all';
    update('rows');
  }
  let unread = 0;
  for (const chat of state.chats.values()) if (chat.unread) unread++;
  title.textContent = texts.title;
  search.placeholder = texts.search;
  search.setAttribute('aria-label', texts.search);
  if (search.value !== state.query) search.value = state.query;
  const one = (filter, name) =>
    button(filter, name, null, () => choose(filter), { 'aria-pressed': String(state.filter === filter) });
  paint(buttons, [state.language, state.filter, unread, unsent], () => [
    one('all', texts.all),
    one('unread', `${texts.unread} (${unread})`),
    unsent > 0 && one('unsent', `${texts.unsent} (${unsent})`),
  ]);
}

// ---- the chats

function matcher(unsent) {
  const words = plain(state.query.trim());
  const digits = state.query.replace(/\D/g, '');
  return (chat) => {
    if (state.filter === 'unread' && !chat.unread) return false;
    if (state.filter === 'unsent' && !unsent.has(chat.id)) return false;
    return !words || plain(nameOf(chat)).includes(words) || Boolean(digits && chat.number?.includes(digits));
  };
}

function preview({ last }, failed) {
  const texts = t().list;
  if (failed)
    return [
      h(
        'b',
        { class: failed.state === 'notSent' && 'bad' },
        `${failed.state === 'unknown' ? texts.unknown : texts.notSent} `,
      ),
      failed.text,
    ];
  if (!last) return null;
  if (last.isMine) return `${texts.you} ${summary(last)}`;
  return last.author?.name ? `${last.author.name.split(' ')[0]}: ${summary(last)}` : summary(last);
}

/** The window of each chat: lit, with how many are unread; dark, with the initial. */
function pane({ name, unread }) {
  if (!unread) return h('span', { class: 'window', 'aria-hidden': 'true' }, name ? [...name][0] : '#');
  return h(
    'span',
    { class: 'window lit' },
    h('span', { 'aria-hidden': 'true' }, unread > 99 ? '99+' : unread),
    h('span', { class: 'unseen' }, t().list.unreadCount(unread)),
  );
}

function row(chat, failed) {
  const isOpen = chat.id === state.openId;
  const props = { type: 'button', class: 'row', key: chat.id, 'aria-current': isOpen && 'true' };
  return h(
    'li',
    null,
    h(
      'button',
      { ...props, onclick: () => openPane(chat.id) },
      pane(chat),
      h('span', { class: 'name' }, nameOf(chat)),
      h('span', { class: 'when' }, chat.at && shortDate(chat.at)),
      h('span', { class: 'preview' }, preview(chat, failed)),
      chat.isGroup && h('span', { class: 'tag' }, t().list.group),
    ),
  );
}

export function paintRows() {
  const unsent = unsentChats();
  const shown = newestFirst([...state.chats.values()].filter(matcher(unsent)));
  const today = dayOf(Date.now());
  const { language, openId } = state;
  sync(
    list,
    shown.map((chat) => {
      const failed = unsent.get(chat.id);
      const sign = JSON.stringify([language, today, chat, chat.id === openId, failed?.state, failed?.text]);
      return { key: chat.id, sign, make: () => row(chat, failed) };
    }),
  );
  list.hidden = !shown.length;
  paintUnder(shown.length);
  paintFresh(shown[0]);
}

/** Under the chats: how to get more of them, or why there is none. */
function paintUnder(count) {
  const { language, filter, query, nextChats, moreChats, areChatsLoaded, chatsProblem } = state;
  const texts = t().list;
  const clear = () => {
    Object.assign(state, { filter: 'all', query: '' });
    update('filters', 'rows');
    byKey('all').focus();
  };
  paint(
    under,
    [language, filter, query && 1, count > 0, Boolean(nextChats), moreChats, areChatsLoaded, chatsProblem],
    () => {
      if (!areChatsLoaded) {
        if (!chatsProblem) return h('p', { class: 'loading' }, t().loading);
        const retry = button('chats-retry', t().retry, 'plain', loadAll);
        return h(
          'div',
          { class: 'none' },
          h('h3', null, texts.problem),
          h('p', null, problemText(chatsProblem)),
          retry,
        );
      }
      const isLoading = moreChats === 'loading';
      return [
        !count &&
          (filter !== 'all' || query) &&
          h(
            'div',
            { class: 'none' },
            h('p', null, filter === 'unread' && !query ? texts.noneUnread : texts.none),
            button('clear', texts.clear, 'plain', clear),
          ),
        nextChats &&
          h(
            'div',
            { class: 'none' },
            moreChats && !isLoading && h('p', null, `${texts.moreProblem} ${problemText(moreChats)}`),
            button('more', isLoading ? t().loading : texts.more, 'plain', loadMoreChats, {
              'aria-disabled': isLoading && 'true',
            }),
          ),
      ];
    },
  );
}

// ---- what comes while the list is being read further down

let seenAt = 0;
function paintFresh(first) {
  const newest = first?.at ?? 0;
  if (rows.scrollTop < 40 || newest < seenAt || first?.last?.isMine) seenAt = newest;
  const isShown = newest > seenAt;
  paint(at('rows-fresh'), [state.language, isShown], () => {
    const toTop = () => {
      rows.scrollTop = 0;
      list.querySelector('.row')?.focus({ preventScroll: true });
    };
    return isShown && button('rows-top', t().list.fresh, 'go', toTop);
  });
}

rows.addEventListener(
  'scroll',
  () => {
    if (rows.scrollTop < 40 && at('rows-fresh').firstChild) update('rows');
    const left = rows.scrollHeight - rows.scrollTop - rows.clientHeight;
    if (left < NEAR_END_PX && state.nextChats && !state.moreChats && rows.scrollTop > 0) void loadMoreChats();
  },
  { passive: true },
);

// With the arrows, from one chat to another without the tab key.
rows.addEventListener('keydown', (event) => {
  const step = { ArrowUp: 'previousElementSibling', ArrowDown: 'nextElementSibling' }[event.key];
  const next = step && document.activeElement.closest('li')?.[step]?.querySelector('.row');
  if (!next) return;
  event.preventDefault();
  next.focus();
});
