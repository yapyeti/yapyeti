// The list of chats, with its filters.
import { openPane } from './conversation.js';
import { at, button, byKey, h, paint, sync } from './dom.js';
import { chooser, chosenLabel, labelsOf, showChooser } from './labels.js';
import { loadAll, loadMoreChats, loadMoreFound, search, searchSoon } from './load.js';
import { newestFirst, unsentChats } from './changes.js';
import { state, t, update } from './store.js';
import { dayOf, nameOf, plain, problemText, shortDate, summary } from './words.js';

const NEAR_END_PX = 600;
const MOST_LETTERS = 120;

const rows = at('rows');
const list = h('ul');
const under = h('div', { class: 'under' });
rows.append(list, under);

// ---- the filters

const buttons = h('div', { class: 'choices' });
const labels = h('div', { id: 'label-choices', class: 'label-choices' });
const field = h('input', {
  type: 'search',
  key: 'search',
  name: 'search',
  maxlength: MOST_LETTERS,
  autocomplete: 'off',
  oninput: () => {
    state.query = field.value;
    searchSoon();
    update('rows');
    rows.scrollTop = 0;
  },
});
const title = h('h2', { class: 'unseen' });
at('filters').append(title, buttons, labels, field);
at('filters').addEventListener('keydown', ({ key }) => {
  if (key !== 'Escape' || !state.isChoosingLabel) return;
  showChooser(false);
  byKey('labels').focus();
});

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
  field.placeholder = texts.search;
  field.setAttribute('aria-label', texts.search);
  if (field.value !== state.query) field.value = state.query;
  const { language, isChoosingLabel } = state;
  const label = chosenLabel();
  const byLabel = t().labels.title;
  const one = (filter, name) =>
    button(filter, name, null, () => choose(filter), { 'aria-pressed': String(state.filter === filter) });
  paint(buttons, [language, state.filter, unread, unsent, label, isChoosingLabel], () => [
    one('all', texts.all),
    one('unread', `${texts.unread} (${unread})`),
    unsent > 0 && one('unsent', `${texts.unsent} (${unsent})`),
    button(
      'labels',
      h('span', null, label?.name ?? byLabel),
      label && 'by-label',
      () => showChooser(!isChoosingLabel),
      {
        'aria-label': label && `${byLabel}: ${label.name}`,
        'aria-expanded': String(isChoosingLabel),
        'aria-controls': 'label-choices',
      },
    ),
  ]);
  labels.hidden = !isChoosingLabel;
  paint(labels, [language, isChoosingLabel, isChoosingLabel && [state.labels, state.label]], () =>
    isChoosingLabel ? chooser() : null,
  );
}

// ---- the chats

/** The label and the text, as the service looks for them: another rule would hide what it finds. */
function matcher(unsent) {
  const { filter, label, query, found } = state;
  const words = plain(query.trim());
  const digits = /^[\d\s+().-]+$/.test(query) && query.replace(/\D/g, '');
  return ({ id, name = '', number, labels: has, unread, at: time }) => {
    if (filter === 'unread' && !unread) return false;
    if (filter === 'unsent' && !unsent.has(id)) return false;
    // Somebody who has a card and no message is only for who looks for them.
    if (!found) return Boolean(time) || unsent.has(id);
    if (label && !has?.includes(label)) return false;
    return !words || plain(name).includes(words) || Boolean(digits && number?.includes(digits));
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

/** One label: the one that is looked for, or the first one that it has. */
function tagOf(chat) {
  if (chat.isGroup) return t().list.group;
  const has = labelsOf(chat);
  return (has.find(({ id }) => id === state.label) ?? has[0])?.name;
}

function row(chat, failed) {
  const isOpen = chat.id === state.openId;
  const props = { type: 'button', class: 'row', key: chat.id, 'aria-current': isOpen && 'true' };
  const tag = tagOf(chat);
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
      tag && h('span', { class: 'tag' }, tag),
    ),
  );
}

export function paintRows() {
  const unsent = unsentChats();
  const { language, openId, chats, found } = state;
  // What the page has already is seen while the service looks among all of them.
  const all = found ? new Map([...found.chats, ...chats]) : chats;
  const shown = newestFirst([...all.values()].filter(matcher(unsent)));
  const today = dayOf(Date.now());
  sync(
    list,
    shown.map((chat) => {
      const failed = unsent.get(chat.id);
      const sign = JSON.stringify([
        language,
        today,
        chat,
        chat.id === openId,
        failed?.state,
        failed?.text,
        tagOf(chat),
      ]);
      return { key: chat.id, sign, make: () => row(chat, failed) };
    }),
  );
  list.hidden = !shown.length;
  paintUnder(shown.length);
  paintFresh(shown[0]);
}

/** Under the chats: how to get more of them, or why there is none. */
function paintUnder(count) {
  const { language, filter, query, label, found, areChatsLoaded, chatsProblem } = state;
  const next = found ? found.next : state.nextChats;
  const more = found ? found.more : state.moreChats;
  const texts = t().list;
  const clear = () => {
    Object.assign(state, { filter: 'all', query: '', label: null });
    void search();
    update('filters', 'rows');
    byKey('all').focus();
  };
  const noneText = () => {
    if (filter === 'unread') return texts.noneUnread;
    return label && !query.trim() ? t().labels.noChats(chosenLabel()?.name ?? '') : texts.none;
  };
  paint(
    under,
    [
      language,
      filter,
      Boolean(query.trim()),
      label && chosenLabel()?.name,
      count > 0,
      Boolean(next),
      more,
      areChatsLoaded,
      chatsProblem,
      Boolean(found),
      found?.isLoaded,
      found?.problem,
    ],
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
      if (found?.problem)
        return h(
          'div',
          { class: 'none' },
          h('p', null, `${texts.searchProblem} ${problemText(found.problem)}`),
          button('search-retry', t().retry, 'plain', search),
        );
      if (found && !found.isLoaded) return h('p', { class: 'loading' }, texts.searching);
      const isLoading = more === 'loading';
      return [
        !count &&
          (filter !== 'all' || found) &&
          h('div', { class: 'none' }, h('p', null, noneText()), button('clear', texts.clear, 'plain', clear)),
        next &&
          h(
            'div',
            { class: 'none' },
            more && !isLoading && h('p', null, `${texts.moreProblem} ${problemText(more)}`),
            button('more', isLoading ? t().loading : texts.more, 'plain', found ? loadMoreFound : loadMoreChats, {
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
    if (left > NEAR_END_PX || !rows.scrollTop) return;
    const { found, nextChats, moreChats } = state;
    if (found?.next && !found.more) void loadMoreFound();
    else if (!found && nextChats && !moreChats) void loadMoreChats();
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
