// The labels: the ones of a chat, to choose one for the list, and the page where they are made, renamed and deleted.
import { ask, askJson } from './api.js';
import { button, byKey, h } from './dom.js';
import { loadLabels, search } from './load.js';
import { go } from './routes.js';
import { state, t, update } from './store.js';
import { problemText, withoutTurns } from './words.js';

export const MOST_LETTERS = 40;

const named = ({ id, name }) => ({ id, name: withoutTurns(name) });
/** The ones of a chat that there are: one that was just deleted, or made, can be missing for a moment. */
export const labelsOf = (chat) => (state.labels ?? []).filter(({ id }) => chat?.labels?.includes(id)).map(named);
export const freeLabels = (chat) => (state.labels ?? []).filter(({ id }) => !chat.labels?.includes(id)).map(named);
export const chosenLabel = () => {
  const found = state.labels?.find(({ id }) => id === state.label);
  return found && named(found);
};

// ---- to choose one, under the filters

export function showChooser(isShown) {
  state.isChoosingLabel = isShown;
  update('filters');
}

function choose(id) {
  Object.assign(state, { label: id, isChoosingLabel: false });
  void search();
  update('filters', 'rows');
  byKey('labels')?.focus();
}

export function toLabels() {
  go({ view: 'labels' });
  byKey('page-title')?.focus();
}

export function chooser() {
  const { labels: texts, loading } = t();
  const { labels, label } = state;
  const one = (id, name, count) =>
    h(
      'li',
      null,
      button(
        `choose-${id}`,
        [h('span', null, name), h('span', { class: 'nothing' }, count)],
        'label-choice',
        () => choose(id),
        {
          'aria-pressed': id && String(id === label),
        },
      ),
    );
  return [
    !labels && h('p', { class: 'nothing' }, loading),
    labels?.length === 0 && h('p', { class: 'nothing' }, texts.none),
    labels?.length > 0 &&
      h(
        'ul',
        null,
        label && one(null, texts.all),
        labels.map(({ id, name, people }) => one(id, withoutTurns(name), String(people))),
      ),
    button('labels-manage', texts.manage, 'plain', toLabels),
  ];
}

// ---- the page

function edit(more, focus) {
  state.labelEdit = more;
  update('page');
  byKey(focus)?.focus();
}
const close = (focus) => () => edit(null, focus);

/** Runs what was asked, and says beside it what went wrong. What was written stays. */
async function saving(work, focus) {
  const one = state.labelEdit;
  if (one.isSaving) return;
  Object.assign(one, { isSaving: true, problem: null });
  update('page');
  try {
    await work();
    // The event comes too, but whoever pressed sees it at once.
    await loadLabels().catch(() => {});
    if (state.labelEdit === one) edit(null, focus);
  } catch ({ code, now }) {
    one.problem = code === 'signedOut' ? null : code;
    // It is saved over the name that the person has seen.
    if (now) Object.assign(one, { version: now.version, renamed: withoutTurns(now.name) });
  } finally {
    one.isSaving = false;
    update('page');
  }
}

function save(event) {
  event.preventDefault();
  const { id, name, version } = state.labelEdit;
  const body = { name: name.trim(), ...(id && { version }) };
  if (body.name)
    return void saving(
      () => askJson(id ? `labels/${id}` : 'labels', { method: 'POST', body }),
      id ? `label-edit-${id}` : 'label-new',
    );
  state.labelEdit.problem = 'noName';
  update('page');
  byKey('label-name').focus();
}

function problemOf({ problem, renamed }) {
  const { labels: texts } = t();
  if (!problem) return null;
  const line = problem === 'changedBefore' ? texts.renamed(renamed) : problemText(problem, texts.problems);
  return h('p', { id: 'label-wrong', class: 'bad', role: 'alert' }, line);
}

function editor() {
  const { labels: texts } = t();
  const { id, name, isSaving, problem } = state.labelEdit;
  const back = id ? `label-edit-${id}` : 'label-new';
  return h(
    'form',
    { class: 'label-form', novalidate: true, onsubmit: save },
    h('label', { for: 'label-name' }, texts.name),
    h('input', {
      id: 'label-name',
      key: 'label-name',
      name: 'label',
      value: name,
      maxlength: MOST_LETTERS,
      autocomplete: 'off',
      'aria-invalid': problem && 'true',
      'aria-describedby': problem && 'label-wrong',
      oninput: ({ target }) => (state.labelEdit.name = target.value),
    }),
    problemOf(state.labelEdit),
    h(
      'div',
      { class: 'acts' },
      button('label-cancel', texts.cancel, 'plain', close(back)),
      h('button', { type: 'submit', class: 'go', key: 'label-save', 'aria-disabled': isSaving && 'true' }, texts.save),
    ),
  );
}

function sure({ id, name, people }) {
  const { labels: texts } = t();
  const { version, isSaving } = state.labelEdit;
  const remove = () => saving(() => ask(`labels/${id}?version=${version}`, { method: 'DELETE' }), 'page-title');
  return h(
    'div',
    { class: 'sure' },
    h('p', null, texts.sure(name, people)),
    problemOf(state.labelEdit),
    button('label-keep', texts.keep, 'plain', close(`label-delete-${id}`)),
    button('label-delete-now', texts.delete, 'stop', remove, { 'aria-disabled': isSaving && 'true' }),
  );
}

function row(label) {
  const { labels: texts } = t();
  const { id, name, version, people } = label;
  const { labelEdit } = state;
  if (labelEdit?.id === id) return labelEdit.isDeleting ? sure(label) : editor();
  const begin = (isDeleting) => () => edit({ id, name, version, isDeleting }, isDeleting ? 'label-keep' : 'label-name');
  return h(
    'div',
    { class: 'label-row' },
    h('span', { class: 'label-name' }, name, h('span', { class: 'nothing' }, texts.used(people))),
    button(`label-edit-${id}`, texts.edit, 'bare', begin(false), { 'aria-label': `${texts.edit}: ${name}` }),
    button(`label-delete-${id}`, texts.delete, 'bare', begin(true), { 'aria-label': `${texts.delete}: ${name}` }),
  );
}

/** What is written in a field is not here, as the field has it. */
export function labelsSign() {
  const { labels, labelEdit } = state;
  const { name: _, ...rest } = labelEdit ?? {};
  return [labels, labelEdit && rest];
}

export function labelsPage() {
  const { labels: texts, loading } = t();
  const { labels, labelEdit } = state;
  const all = labels?.map((one) => ({ ...one, ...named(one) }));
  return [
    h('h2', { key: 'page-title', tabindex: '-1' }, texts.title),
    h('p', { class: 'nothing' }, !all ? loading : all.length ? texts.about : texts.none),
    all?.length > 0 &&
      h(
        'ul',
        { class: 'label-list' },
        all.map((one) => h('li', null, row(one))),
      ),
    labelEdit && !labelEdit.id
      ? [h('h3', null, texts.fresh), editor()]
      : button('label-new', texts.add, 'plain', () => edit({ name: '' }, 'label-name')),
  ];
}
