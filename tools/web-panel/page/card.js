// The card of who is in the open chat: who it is, the labels, and what the team wrote. What a person is writing in it is in
// `noting.js`, and is painted from there: what comes from the others does not take it away.
import { callButton, signOfCall, whyNoCall } from './call.js';
import { isClash, newestFirst } from './changes.js';
import { at, button, byKey, h, icon, paint, sync } from './dom.js';
import { freeLabels, labelsOf, MOST_LETTERS } from './labels.js';
import { loadCard, loadOlderNotes } from './load.js';
import * as noting from './noting.js';
import { go } from './routes.js';
import { isOwner, openChat, state, t, update } from './store.js';
import { LOCALES } from './texts.js';
import { dayOf, moment, nameOf, numberOf, problemText, withoutTurns } from './words.js';

/** A note that is longer than this is cut until somebody asks for all of it. */
const LONG = { letters: 600, lines: 12 };

const root = at('card');
const head = h('div', { class: 'card-head' });
const told = h('div');
const calling = h('div', { class: 'calling' });
const labels = h('div');
const title = h('h3');
const field = h('textarea', {
  id: 'note',
  key: 'note',
  name: 'note',
  rows: '2',
  'aria-describedby': 'note-help',
  oninput: () => {
    noting.writeNew(state.openId, field.value);
    update('card');
  },
});
const name = h('label', { for: 'note' });
const help = h('p', { id: 'note-help', class: 'nothing' });
const wrong = h('div');
const save = h('button', { type: 'submit', class: 'plain', key: 'save-note' });
const form = h('form', { class: 'note', onsubmit: saveNew }, name, field, help, wrong, save);
const entries = h('ul', { class: 'entries' });
const under = h('div', { class: 'under' });
const away = h('div', { class: 'away' });
const PERSON = [labels, title, form, entries, under, away];
root.append(head, told, calling, ...PERSON);

/** After what was pressed goes away. In another place, the person already went on. */
const focusLost = (key) => document.activeElement === document.body && byKey(key)?.focus();

export function openCard() {
  go({ pane: 'card' });
  byKey('card-title')?.focus();
}

export function paintCard() {
  const { view, openId, card, language } = state;
  const chat = openChat();
  const texts = t().card;
  root.hidden = view !== 'inbox' || !openId;
  root.setAttribute('aria-label', texts.title);
  const back = () => {
    go({ pane: 'chat' });
    byKey('to-card')?.focus();
  };
  paint(head, [language, openId, chat?.name, chat?.number], () => [
    button('card-back', icon('back'), 'back', back, { 'aria-label': t().back, title: t().back }),
    h(
      'div',
      { class: 'who' },
      h('h2', { key: 'card-title', tabindex: '-1' }, chat ? nameOf(chat) : t().loading),
      chat?.name && chat.number && h('p', null, numberOf(chat.number)),
    ),
  ]);
  paint(told, [language, chat?.isGroup, card?.isDoubtful], () => [
    chat?.isGroup && h('p', { class: 'nothing' }, texts.group),
    !chat?.isGroup && card?.isDoubtful && h('p', { class: 'doubtful' }, texts.doubtful),
  ]);
  paint(calling, [language, openId, signOfCall(chat)], () => {
    const why = whyNoCall(chat);
    return [callButton('call', chat, 'plain call-button'), why && h('p', { class: 'nothing' }, why)];
  });
  const isPerson = Boolean(chat && card && !chat.isGroup);
  for (const part of PERSON) part.hidden = !isPerson;
  clearFor(isPerson ? card : undefined);
  if (!isPerson) return;
  paintLabels(chat, card);
  title.textContent = texts.notes;
  paintNew(card);
  sync(entries, itemsOf(card));
  entries.hidden = !entries.firstChild;
  paintUnder(card);
  paintAway(chat, card);
}

let painted;
/** What was painted of another card goes, also for who signs out. Its buttons would go on doing things to that other one. */
function clearFor(card) {
  if (card === painted) return;
  painted = card;
  for (const part of [labels, under, away]) paint(part, null, () => null);
  sync(entries, []);
  whole.clear();
  field.value = '';
}

// ---- the labels

function paintLabels(chat, card) {
  const { card: texts } = t();
  const { language, labels: all } = state;
  const mine = labelsOf(chat);
  const rest = freeLabels(chat);
  const { id: chatId, isAdding } = card;
  const show = (isShown) => {
    card.isAdding = isShown;
    update('card');
  };
  const change = (id, isOn) => async () => {
    if (await noting.setLabel(chatId, id, isOn)) show(false);
    focusLost('add-label');
  };
  const one = ({ id, name }) =>
    h(
      'li',
      null,
      button(`label-off-${id}`, [h('span', null, name), icon('close', 16)], 'label', change(id, false), {
        'aria-label': texts.removeLabel(name),
        title: texts.removeLabel(name),
      }),
    );
  const free = ({ id, name }) => h('li', null, button(`label-on-${id}`, name, 'label free', change(id, true)));
  paint(labels, [language, chatId, Boolean(all), mine, isAdding, isAdding && rest], () => [
    h('h3', null, texts.labels),
    mine.length
      ? h('ul', { class: 'labels' }, mine.map(one))
      : h('p', { class: 'nothing' }, all ? texts.noLabels : t().loading),
    button('add-label', isAdding ? texts.closeLabels : texts.addLabel, 'plain', () => show(!isAdding), {
      'aria-expanded': String(Boolean(isAdding)),
    }),
    isAdding && rest.length > 0 && h('ul', { class: 'labels' }, rest.map(free)),
    isAdding && newLabel(card, show),
  ]);
}

function newLabel(card, show) {
  const { card: texts } = t();
  const make = async (event) => {
    event.preventDefault();
    const text = card.labelName?.trim();
    if (!text) return byKey('new-label').focus();
    if (!(await noting.makeAndSet(card.id, text))) return;
    card.labelName = '';
    show(false);
    focusLost('add-label');
  };
  return h(
    'form',
    { class: 'note', onsubmit: make },
    h('label', { for: 'new-label' }, texts.newLabel),
    h('input', {
      id: 'new-label',
      key: 'new-label',
      name: 'label',
      value: card.labelName ?? '',
      maxlength: MOST_LETTERS,
      autocomplete: 'off',
      oninput: ({ target }) => (card.labelName = target.value),
    }),
    h('button', { type: 'submit', class: 'plain', key: 'make-label' }, texts.makeLabel),
  );
}

// ---- a new note. Its field is always the same, as the one of the messages

function saveNew(event) {
  event.preventDefault();
  field.focus();
  void noting.saveNew(state.openId);
}

const count = (value) => value.toLocaleString(LOCALES[state.language]);
const lengthOf = (text = '') => text.trim().length;
/** Why it cannot be saved, or what went wrong when it was asked for. */
function wrongOf({ text, problem } = {}) {
  const { card: texts } = t();
  const letters = lengthOf(text);
  if (letters > noting.MOST) return texts.tooLong(count(letters), count(noting.MOST));
  return problem ? `${texts.notSaved} ${problemText(problem)}` : '';
}

function paintNew({ id }) {
  const { card: texts } = t();
  const mine = state.newNotes.get(id);
  const text = mine?.text ?? '';
  if (field.value !== text) field.value = text;
  field.readOnly = Boolean(mine?.isSaving);
  name.textContent = texts.newNote;
  help.textContent = texts.noteHelp;
  // Safari loses the click if the label is put again between the press and the click.
  if (save.textContent !== texts.saveNote) save.textContent = texts.saveNote;
  const line = wrongOf(mine);
  if (mine?.isSaving || lengthOf(text) > noting.MOST) save.setAttribute('aria-disabled', 'true');
  else save.removeAttribute('aria-disabled');
  paint(wrong, [line], () => line && h('p', { class: 'bad', role: 'alert' }, line));
}

// ---- the notes that there are

/** The ones that somebody asked to see whole. */
const whole = new Set();

function itemsOf({ id: chatId, notes }) {
  const { language, edits } = state;
  const today = dayOf(Date.now());
  // One that this person is changing can be gone, or be older than the ones that are loaded. To delete it is asked again.
  const isWriting = (edit) => edit.chatId === chatId && edit.kind === 'edit';
  const away = [...edits].filter(([id, edit]) => isWriting(edit) && !notes.has(id));
  const all = newestFirst([...notes.values(), ...away.map(([id, { at }]) => ({ id, at, isAway: true }))]);
  return all.map((note) => {
    const edit = edits.get(note.id);
    const { text = '', ...rest } = edit ?? {};
    // The version says it all of a note, which can be very long.
    const { version, isAway } = note;
    const isWhole = whole.has(note.id);
    const sign = JSON.stringify([language, today, version, isAway, rest, lengthOf(text) > noting.MOST, isWhole]);
    const make = () => h('li', null, edit?.kind === 'edit' ? editor(note, edit) : noteOf(note, edit, isWhole));
    return { key: note.id, sign, make };
  });
}

const isLong = (text) => text.length > LONG.letters || text.split('\n').length > LONG.lines;

function noteOf(note, edit, isWhole) {
  const { card: texts } = t();
  const { id, text, by, at: time, changedBy, changedAt } = note;
  const toggle = () => {
    if (!whole.delete(id)) whole.add(id);
    update('card');
  };
  const begin = (kind, focus) => () => {
    noting.begin(kind, state.card.id, note);
    byKey(focus)?.focus();
  };
  const about = withoutTurns(text).slice(0, 40);
  return [
    h('p', { class: isLong(text) && !isWhole ? 'said cut' : 'said' }, withoutTurns(text)),
    isLong(text) &&
      button(`note-whole-${id}`, isWhole ? texts.less : texts.whole, 'bare', toggle, {
        'aria-expanded': String(isWhole),
      }),
    h('p', { class: 'nothing' }, `${by} · ${moment(time)}`),
    changedBy && h('p', { class: 'nothing' }, `${texts.changedBy(changedBy)} · ${moment(changedAt)}`),
    edit?.kind === 'changed' && h('p', { class: 'bad', role: 'alert' }, texts.notDeleted(changedBy ?? by)),
    edit?.kind === 'delete'
      ? sureOf(id, edit)
      : h(
          'div',
          { class: 'acts' },
          button(`note-edit-${id}`, texts.change, 'bare', begin('edit', `edit-${id}`), {
            'aria-label': `${texts.change}: ${about}`,
          }),
          button(`note-delete-${id}`, texts.delete, 'bare', begin('delete', `keep-${id}`), {
            'aria-label': `${texts.delete}: ${about}`,
          }),
        ),
  ];
}

const problemOf = (edit) => {
  const line = wrongOf(edit);
  return line && h('p', { class: 'bad', role: 'alert' }, line);
};

function sureOf(id, edit) {
  const { card: texts } = t();
  const keep = () => {
    noting.stop(id);
    byKey(`note-delete-${id}`)?.focus();
  };
  const remove = async () => {
    await noting.remove(id);
    focusLost('card-title');
  };
  return h(
    'div',
    { class: 'sure' },
    h('p', null, texts.sure),
    problemOf(edit),
    button(`keep-${id}`, texts.keep, 'plain', keep),
    button(`remove-${id}`, texts.delete, 'stop', remove, { 'aria-disabled': edit.isSaving && 'true' }),
  );
}

/** The field with what this person writes. If another one changed or deleted the note, with what they did and what can be done. */
function editor(note, edit) {
  const { card: texts } = t();
  const { id } = note;
  const { isGone, isSaving } = edit;
  const hasClash = isClash(edit, note);
  const then = (work) => async () => {
    await work();
    focusLost(`note-edit-${id}`);
    focusLost('card-title');
  };
  const stop = then(() => noting.stop(id));
  const saveMine = then(() => (hasClash || isGone ? noting.saveAsNew(id) : noting.saveChange(id, edit.version)));
  const over = then(() => noting.saveChange(id, note.version));
  const submit = (event) => {
    event.preventDefault();
    void saveMine();
  };
  const theirs = hasClash && [
    h('p', { class: 'bad' }, texts.clash(note.changedBy ?? note.by)),
    h('blockquote', { tabindex: '0', 'aria-label': texts.theirs }, withoutTurns(note.text)),
  ];
  return h(
    'form',
    { class: 'note', onsubmit: submit },
    theirs,
    isGone && h('p', { class: 'bad' }, texts.gone),
    h('label', { for: `edit-${id}` }, hasClash || isGone ? texts.yours : texts.changeNote),
    h('textarea', {
      id: `edit-${id}`,
      key: `edit-${id}`,
      name: 'note',
      rows: '4',
      value: edit.text,
      readonly: isSaving,
      oninput: ({ target }) => {
        edit.text = target.value;
        update('card');
      },
    }),
    problemOf(edit),
    h(
      'div',
      { class: 'acts' },
      h(
        'button',
        { type: 'submit', class: 'plain', key: `save-${id}`, 'aria-disabled': isSaving && 'true' },
        hasClash || isGone ? texts.saveAsNew : texts.save,
      ),
      hasClash && button(`over-${id}`, texts.saveOver, 'plain', over, { 'aria-disabled': isSaving && 'true' }),
      button(`stop-${id}`, hasClash ? texts.keepTheirs : isGone ? texts.discard : texts.cancel, 'bare', stop),
    ),
  );
}

// ---- under them

function paintUnder(card) {
  const { card: texts, loading, retry } = t();
  const { isLoaded, problem, next, older, notes } = card;
  const isLoading = older === 'loading';
  paint(under, [state.language, isLoaded, problem, Boolean(next), older, notes.size > 0], () => {
    if (problem)
      return h(
        'div',
        { class: 'none' },
        h('p', null, `${texts.problem} ${problemText(problem)}`),
        button('card-retry', retry, 'plain', loadCard),
      );
    if (!isLoaded) return h('p', { class: 'loading' }, loading);
    if (!next) return !notes.size && h('p', { class: 'nothing' }, texts.noNotes);
    return [
      older && !isLoading && h('p', { class: 'bad' }, `${texts.olderProblem} ${problemText(older)}`),
      button('older-notes', isLoading ? loading : texts.older, 'plain', loadOlderNotes, {
        'aria-disabled': isLoading && 'true',
      }),
    ];
  });
}

/** All that there is of a person, for who asks for it to be deleted. */
function paintAway(chat, card) {
  const { card: texts } = t();
  const isShown = isOwner() && card.isLoaded && (card.notes.size > 0 || labelsOf(chat).length > 0);
  const { isForgetting } = card;
  const ask = (isAsked, focus) => () => {
    card.isForgetting = isAsked;
    update('card');
    byKey(focus)?.focus();
  };
  const forget = async () => {
    if (await noting.forgetAll(card.id)) card.isForgetting = false;
    update('card');
    focusLost('card-title');
  };
  paint(away, [state.language, isShown, isForgetting, nameOf(chat)], () => {
    if (!isShown) return null;
    if (!isForgetting) return button('forget', texts.forget, 'bare', ask(true, 'keep-all'));
    return h(
      'div',
      { class: 'sure' },
      h('p', null, texts.sureAll(nameOf(chat))),
      button('keep-all', texts.keep, 'plain', ask(false, 'forget')),
      button('forget-now', texts.forgetNow, 'stop', forget),
    );
  });
}
