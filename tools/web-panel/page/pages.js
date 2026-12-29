// What is in the place of the inbox: the connection, the settings of the calls, and the page about the panel. And the yeti, if there is nothing to see.
import { allowedPage, allowedSign, leaveAllowed, seeAllowed } from './allowed.js';
import { connectionPage, connectionSign, leaveConnection, seeConnection } from './connection.js';
import { visit } from './crown.js';
import { at, button, h, link, paint } from './dom.js';
import { labelsPage, labelsSign } from './labels.js';
import { theme } from './look.js';
import { isOwner, lineName, state, t } from './store.js';

/** The notice is a condition of the license, so it does not wait for any answer. */
function aboutPage() {
  const { about: texts, menu } = t();
  const { about } = state;
  const { documentation, license } = about?.links ?? {};
  const fact = (name, value) => h('div', null, h('dt', null, name), h('dd', null, value));
  const place = (href, name) =>
    href && h('li', null, link(href, [name, h('span', { class: 'unseen' }, ` (${menu.newTab})`)]));
  return [
    h('h2', { key: 'page-title', tabindex: '-1' }, texts.title),
    h('p', { class: 'big' }, texts.notice),
    h('p', null, texts.bots),
    about &&
      h(
        'dl',
        { class: 'detail' },
        fact(texts.panel, about.panel),
        fact(texts.yapyeti, about.yapyeti ?? texts.noVersion),
      ),
    about && h('ul', { class: 'links' }, place(documentation, texts.documentation), place(license, texts.license)),
  ];
}

export function paintPage() {
  const { view, language, about, session } = state;
  at('page').hidden = view === 'inbox';
  at('page').dataset.view = view;
  if (view !== 'connection' || !session) leaveConnection();
  else seeConnection();
  if (view !== 'allowed' || !session) leaveAllowed();
  else seeAllowed();
  if (!session || view === 'inbox') return paint(at('page'), null, () => null);
  if (view === 'about') return paint(at('page'), [view, language, about], aboutPage);
  if (view === 'labels') return paint(at('page'), [view, language, ...labelsSign()], labelsPage);
  if (view === 'allowed') return paint(at('page'), [view, language, ...allowedSign()], allowedPage);
  paint(at('page'), [view, language, ...connectionSign()], connectionPage);
}

/** Beside the list, if no chat is open; and alone, if there is no chat at all. */
export function paintEmpty() {
  const { view, openId, chats, areChatsLoaded, language, status } = state;
  const isAlone = areChatsLoaded && !chats.size;
  at('empty').hidden = view !== 'inbox' || Boolean(openId);
  at('empty').classList.toggle('alone', isAlone);
  at('list').hidden = view !== 'inbox' || isAlone;
  const isUnlinked = isAlone && ['disconnected', 'connecting'].includes(lineName()) && !status.account?.number;
  paint(at('empty'), [language, theme(), isAlone, isUnlinked, isOwner()], () => {
    const { chat, list, notice } = t();
    const [title, text] = !isAlone
      ? [chat.choose, chat.chooseText]
      : isUnlinked
        ? [list.unlinked, !isOwner() && list.unlinkedTeam]
        : [list.empty, list.emptyText];
    return [
      h('img', {
        src: theme() === 'light' ? '/booth-day.webp' : '/booth-night.webp',
        alt: '',
        width: '800',
        height: '680',
      }),
      h('h2', null, title),
      text && h('p', null, text),
      isUnlinked && isOwner() && button('empty-connect', notice.connect, 'go', () => visit('connection')),
    ];
  });
}
