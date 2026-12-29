// The open conversation: who it is with, its messages, and what is on its way out.
import { post } from './api.js';
import { callButton, signOfCall } from './call.js';
import { openCard } from './card.js';
import { oldestFirst, sendsOf, viewOfSend } from './changes.js';
import { at, button, byKey, h, icon, keepPlace, link, paint, sync } from './dom.js';
import { closeFile, closeFiles, fileBox } from './files.js';
import { loadConversation, loadOlder } from './load.js';
import { partsOf } from './links.js';
import { go } from './routes.js';
import { sendBox, SLOW_MS } from './send-box.js';
import { canSend, isWide, openChat, state, t, update } from './store.js';
import { dayOf, hour, longDay, nameOf, numberOf, problemText, summary, withoutTurns } from './words.js';

const AT_END_PX = 80;
const SEEN = ['sent', 'delivered', 'read'];

const log = at('log');
const top = h('div', { class: 'top' });
const items = h('div', { class: 'items' });
const end = h('div', { class: 'end' });
log.append(top, items, end);

/** Opens a chat that a person chose, and puts the focus where they go on. */
export function openPane(id) {
  go({ view: 'inbox', pane: 'chat', openId: id });
  // In a phone, the field would open the keyboard over the conversation.
  const canType = isWide() && matchMedia('(pointer: fine)').matches && byKey('write').offsetWidth > 0;
  byKey(canType ? 'write' : 'title')?.focus();
}

// ---- the head

export function paintHead() {
  const chat = openChat();
  const { language, openId } = state;
  at('chat').hidden = state.view !== 'inbox' || !openId;
  const toList = () => {
    go({ pane: 'list', openId: null });
    (byKey(openId) ?? byKey('search'))?.focus();
  };
  paint(at('head'), [language, openId, chat?.name, chat?.number, chat?.isGroup, signOfCall(chat)], () => {
    if (!openId) return null;
    const below = chat?.isGroup ? t().list.group : chat?.name && numberOf(chat.number);
    return [
      button('back', icon('back'), 'back', toList, { 'aria-label': t().back, title: t().back }),
      h(
        'div',
        { class: 'who' },
        h('h2', { key: 'title', tabindex: '-1' }, chat ? nameOf(chat) : t().loading),
        below && h('p', null, below),
      ),
      callButton('call-chat', chat, 'plain call-button'),
      chat && button('to-card', t().chat.card, 'plain to-card', openCard),
    ];
  });
}

// ---- a message

/** An address with letters of another alphabet can look like a known one, so the real one is told too. */
const realHost = (href) => {
  const { hostname } = new URL(href);
  return hostname.split('.').some((part) => part.startsWith('xn--')) ? ` (${hostname})` : '';
};

/** Only what is an address of the web is a link: the rest stays as text. */
const withLinks = (text) =>
  partsOf(withoutTurns(text)).map(({ text: words, href }) => (href ? link(href, `${words}${realHost(href)}`) : words));

function contentOf(message) {
  const { type, text, location, contacts } = message;
  const texts = t().message;
  if (type === 'deleted') return h('p', { class: 'gone' }, t().type.deleted);
  if (type === 'location') {
    const { name, address, latitude, longitude } = location ?? {};
    const isPlace = Number.isFinite(latitude) && Number.isFinite(longitude);
    const map = `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=16/${latitude}/${longitude}`;
    return [
      h('p', null, h('b', null, name || t().type.location)),
      address && h('p', null, address),
      isPlace && h('p', null, link(map, texts.map)),
    ];
  }
  if (type === 'contact') {
    const one = ({ name, number }) => h('li', null, [name, number].filter(Boolean).join(' · ') || t().list.hidden);
    return [h('p', null, h('b', null, t().type.contact)), h('ul', null, (contacts ?? []).map(one))];
  }
  if (message.file || type === 'text') return text && h('p', null, withLinks(text));
  return [h('p', { class: 'gone' }, texts.unsupported), text && h('p', null, withLinks(text))];
}

const quotedLine = (quoted) =>
  quoted && h('p', { class: 'quoted' }, h('span', { class: 'unseen' }, `${t().chat.answering} `), summary(quoted));

/** Its parts stay the same while it changes, so that a photo stays open and a sound goes on. */
function messageElement(known, { message, author, isSameHand, hasState, reactions }) {
  const element =
    known ??
    h(
      'div',
      null,
      h('p', { class: 'author' }),
      h('div', { class: 'bubble' }, h('div'), h('div', { class: 'held' }), h('div')),
      h('div', { class: 'aside' }),
    );
  const [name, bubble, aside] = element.children;
  const [before, held, after] = bubble.children;
  const { isMine, at: time, state: how, isEdited, file, quoted } = message;
  element.className = ['message', isMine && 'mine', isSameHand && 'follows'].filter(Boolean).join(' ');
  const { chat: texts, state: states } = t();
  name.textContent = isSameHand || !author ? '' : author;
  const who = isMine ? texts.you : author || nameOf(openChat());
  before.replaceChildren(h('span', { class: 'unseen' }, `${who}: `), quotedLine(quoted) || '');
  if (file && message.type !== 'deleted') {
    const box = fileBox(state.conversation.id, message);
    if (box.parentNode !== held) held.replaceChildren(box);
  } else {
    held.replaceChildren();
    closeFile(message.id);
  }
  after.replaceChildren(...[contentOf(message)].flat().filter(Boolean));
  aside.replaceChildren(
    ...[
      h('time', { datetime: new Date(time).toISOString() }, hour(time)),
      isEdited && h('span', null, texts.edited),
      hasState && h('span', { class: how === 'failed' && 'bad' }, states[how]),
      reactions && h('span', { class: 'reactions' }, h('span', { class: 'unseen' }, `${texts.reactions}: `), reactions),
    ].filter(Boolean),
  );
  return element;
}

/** The last one of each person, by the `ref` of its message. */
function reactionsOf(messages) {
  const found = new Map();
  for (const { type, to, text, isMine, author } of messages) {
    if (type !== 'reaction') continue;
    if (!found.has(to)) found.set(to, new Map());
    found.get(to).set(isMine ? 'mine' : (author?.number ?? author?.name ?? 'other'), withoutTurns(text ?? ''));
  }
  return found;
}

/** With the number: anybody can take the name of another one. */
const authorOf = ({ isMine, author }, chat) =>
  !isMine && chat?.isGroup ? [...new Set([nameOf(author), numberOf(author?.number)])].filter(Boolean).join(' · ') : '';

/** The state goes only in the last one of ours that has it: the ones before are the same or better. */
function lastOfEachState(messages) {
  const last = new Map();
  for (const { id, isMine, state: how } of messages) if (isMine && SEEN.includes(how)) last.set(how, id);
  return new Set(last.values());
}

function itemsOf({ id: chatId, chat, messages: known }) {
  const all = oldestFirst(known.values());
  const reactions = reactionsOf(all);
  const messages = all.filter(({ type }) => type !== 'reaction');
  const withState = lastOfEachState(messages);
  const today = dayOf(Date.now());
  const common = `${state.language} ${today} ${chat?.name ?? ''} ${chat?.number ?? ''}`;
  const found = [];
  let before;
  for (const message of messages) {
    const day = dayOf(message.at);
    const isNewDay = !before || day !== before.day;
    const author = authorOf(message, chat);
    const view = {
      message,
      author,
      isSameHand: !isNewDay && before.isMine === message.isMine && before.author === author,
      hasState: message.isMine && (message.state === 'failed' || withState.has(message.id)),
      reactions: [...(reactions.get(message.ref)?.values() ?? [])].filter(Boolean).join(' '),
    };
    if (isNewDay) found.push({ key: `day ${day}`, sign: common, make: () => h('h3', { class: 'day' }, longDay(day)) });
    found.push({
      key: message.id,
      sign: `${common} ${JSON.stringify(view)}`,
      make: (one) => messageElement(one, view),
    });
    before = { day, isMine: message.isMine, author };
  }
  for (const send of sendsOf(chatId, all)) {
    const view = viewOfSend(send);
    const sign = JSON.stringify([
      common,
      view,
      canSend(),
      Math.max(0, (view.retryAt ?? 0) - Date.now()) > 0,
      view.state === 'sending' && Date.now() - view.at > SLOW_MS,
    ]);
    found.push({ key: `send ${send.id}`, sign, make: () => sendBox(send, view) });
  }
  return found;
}

// ---- the whole of it

let painted;
/** Whether the end is on the screen: what comes next is seen as it comes. */
let isAtEnd = true;
let lastTop = 0;

function toEnd() {
  log.scrollTop = log.scrollHeight;
  lastTop = log.scrollTop;
}
/** After sending: what one just wrote has to be seen. */
export function showEnd() {
  isAtEnd = true;
  toEnd();
}

export function paintLog() {
  const { conversation } = state;
  log.setAttribute('aria-label', t().chat.conversation);
  if (painted !== conversation) {
    closeFiles();
    isAtEnd = true;
    painted = conversation;
  }
  if (!conversation) {
    sync(items, []);
    paint(top, null, () => null);
    paint(end, null, () => null);
    return paintFresh();
  }
  const change = () => {
    paintTop(conversation);
    sync(items, itemsOf(conversation));
    paintEnd(conversation);
  };
  if (isAtEnd) {
    change();
    toEnd();
  } else keepPlace(log, items, change);
  if (isAtEnd) conversation.hasFresh = false;
  paintFresh();
}

function paintTop({ isLoaded, problem, next, older, messages }) {
  const { chat: texts, retry, loading } = t();
  paint(top, [state.language, isLoaded, problem, Boolean(next), older, messages.size > 0], () => {
    if (!isLoaded && !problem) return h('p', { class: 'loading' }, loading);
    if (problem)
      return h(
        'div',
        { class: 'none' },
        h('p', null, problem === 'noChat' ? problemText(problem) : `${texts.problem} ${problemText(problem)}`),
        problem !== 'noChat' && button('log-retry', retry, 'plain', loadConversation),
      );
    if (!next) return h('p', { class: 'start' }, messages.size ? texts.start : texts.none);
    const isLoading = older === 'loading';
    return [
      older && !isLoading && h('p', { class: 'start' }, `${texts.olderProblem} ${problemText(older)}`),
      button('older', isLoading ? loading : texts.older, 'plain', loadOlder, { 'aria-disabled': isLoading && 'true' }),
    ];
  });
}

/** At the end of what there is to read, which is where one has just read it. */
function paintEnd({ id, chat, isLoaded }) {
  const isShown = isLoaded && chat?.unread > 0 && canSend();
  const read = async () => {
    try {
      // How many are left comes as an event: something else can have come meanwhile.
      await post(`chats/${id}/read`);
    } catch ({ code }) {
      if (code !== 'signedOut') state.problem = code;
    }
    update('rows', 'filters', 'log', 'notices');
    if (document.activeElement === document.body) byKey('title')?.focus();
  };
  paint(
    end,
    [state.language, isShown, id, chat?.unread, chat?.last?.id],
    () => isShown && button('read', t().chat.markRead, 'plain read', read),
  );
}

function paintFresh() {
  const isShown = Boolean(state.conversation?.hasFresh);
  const go = () => {
    showEnd();
    log.focus({ preventScroll: true });
  };
  paint(at('log-fresh'), [state.language, isShown], () => isShown && button('log-end', t().chat.fresh, 'go', go));
}

/** The time of the first message that is on the screen: a new load goes back at least to it. */
function readingFrom() {
  const edge = log.getBoundingClientRect().top;
  const first = [...items.children].findIndex((element) => element.getBoundingClientRect().bottom > edge);
  const key =
    items.children[first]?.querySelector('time')?.dateTime ??
    items.children[first + 1]?.querySelector('time')?.dateTime;
  return key ? Date.parse(key) : null;
}

let reading;
log.addEventListener(
  'scroll',
  () => {
    const isNear = log.scrollHeight - log.scrollTop - log.clientHeight < AT_END_PX;
    // It also moves by itself: up if something gets shorter, and what comes under the end is told before this. So only who
    // goes down gets to the end, and only who goes up leaves it.
    if (isNear && log.scrollTop > lastTop) isAtEnd = true;
    else if (!isNear && log.scrollTop < lastTop) isAtEnd = false;
    lastTop = log.scrollTop;
    clearTimeout(reading);
    reading = setTimeout(() => {
      const { conversation } = state;
      if (!conversation) return;
      conversation.readingFrom = isAtEnd ? null : readingFrom();
      if (isAtEnd && conversation.hasFresh) update('log');
    }, 100);
  },
  { passive: true },
);

// What a person opens stays where it is, and what is under it goes down.
const onOpen = ({ target }) => {
  if (target.closest('.file button')) isAtEnd = false;
};
// Before the button does its work, which can take it away.
items.addEventListener('click', onOpen, { capture: true });

// A field that grows, or a phone that is turned, does not take the end away.
const sizes = new ResizeObserver(() => isAtEnd && toEnd());
sizes.observe(log);
sizes.observe(items);
