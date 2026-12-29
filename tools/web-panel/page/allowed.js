// The settings of the calls: whether the phone can call any number or only the ones of a list, and how many calls at once.
// YapYeti keeps them, and only lets the panel change them if whoever runs the server allowed it.
import { askJson } from './api.js';
import { button, byKey, h, link, say } from './dom.js';
import { state, t, update } from './store.js';
import { numberOf, problemText } from './words.js';

/**
 * What the service says, in `limits`, and what the person is doing. `step`: `anyone`, before they are sure of it, or the entry
 * that they want to take off. `problem`: `{ place, code }`.
 */
const START = { limits: null, isAsked: false, step: null, number: '', problem: null, isBusy: false };
let now = { ...START };
/** Changes with each request, and when the person leaves: what an older one answers no longer counts. */
let turn = 0;

/** What is written in the field is not here, as the field has it. */
export function allowedSign() {
  const { number: _, ...rest } = now;
  return [rest, state.about?.links?.allowed];
}

function set(change) {
  Object.assign(now, change);
  update('page');
}

/** It is asked for each time that somebody comes, as another person can have changed it. */
export function seeAllowed() {
  if (now.isAsked) return;
  now.isAsked = true;
  void load();
}

export function leaveAllowed() {
  if (!now.isAsked) return;
  turn++;
  now = { ...START };
}

async function load() {
  const mine = ++turn;
  try {
    const limits = await askJson('calls/allowed');
    if (turn === mine) set({ limits });
  } catch ({ code }) {
    // What went wrong before says more, and what there was is still on the page.
    if (turn === mine && !now.problem) set({ problem: { place: 'page', code } });
  }
}

/** Saves one thing. `place` is where what goes wrong is told, and `focus` where the person goes on. */
async function save(change, place, focus) {
  if (now.isBusy) return;
  const mine = ++turn;
  set({ isBusy: true, problem: null });
  try {
    const limits = await askJson('calls/allowed', { method: 'POST', body: change });
    if (turn !== mine) return;
    // They can be writing the next one already.
    const isWritten = change.add && digitsOf(now.number) === change.add;
    set({ limits, isBusy: false, step: null, ...(isWritten && { number: '' }) });
    say(t().allowed.saved);
  } catch ({ code }) {
    if (turn !== mine) return;
    // Without the permission, what the person was changing goes away from the page.
    const isGone = ['limitsLocked', 'limitsTooOld'].includes(code);
    set({ isBusy: false, step: null, problem: { place: isGone ? 'page' : place, code } });
    // The answer can be lost after it was saved, and the permission can be gone.
    const loading = load();
    if (isGone) {
      focus = 'page-title';
      await loading;
      if (!now.isAsked) return;
    }
  }
  // Only if what they had pressed is gone: they can be somewhere else already.
  if (document.activeElement === document.body) byKey(focus)?.focus();
}

const busy = () => ({ 'aria-disabled': now.isBusy && 'true' });
const problemIn = (place) =>
  now.problem?.place === place &&
  h('p', { id: `wrong-${place}`, class: 'bad', role: 'alert' }, problemText(now.problem.code, t().allowed.problems));

// ---- any number, or a list

function choose(isAnyone) {
  if (isAnyone && !now.limits.isAnyone) {
    set({ step: 'anyone', problem: null });
    return byKey('anyone-now')?.focus();
  }
  if (!isAnyone && now.limits.isAnyone) return void save({ isAnyone: false }, 'who', 'who-list');
  set({ step: null, problem: null });
}

function stay(focus) {
  // It is being saved: to go back now would not stop it.
  if (now.isBusy) return;
  set({ step: null });
  byKey(focus)?.focus();
}

function choice() {
  const { allowed: texts } = t();
  const isAnyone = now.step === 'anyone' || now.limits.isAnyone;
  const one = (key, name, value) =>
    h(
      'label',
      null,
      h('input', {
        type: 'radio',
        name: 'who',
        key,
        checked: isAnyone === value,
        disabled: now.isBusy,
        onchange: () => choose(value),
      }),
      name,
    );
  return h(
    'fieldset',
    { class: 'choice' },
    h('legend', null, texts.who),
    one('who-list', texts.list, false),
    one('who-anyone', texts.anyone, true),
  );
}

const sureOfAnyone = () =>
  h(
    'div',
    { class: 'sure' },
    h('p', { role: 'alert' }, t().allowed.sure),
    button('anyone-now', t().allowed.sureNow, 'stop', () => save({ isAnyone: true }, 'who', 'who-anyone'), busy()),
    button('anyone-not', t().allowed.cancel, 'plain', () => stay('who-list'), busy()),
  );

// ---- the list

/** As a person writes it: with a plus, spaces or the 00 of a call to another country. */
const digitsOf = (text) => text.replace(/[\s().-]/g, '').replace(/^(\+|00)/, '');
const nameOf = (entry) => (entry.endsWith('*') ? t().allowed.begins(numberOf(entry.slice(0, -1))) : numberOf(entry));

function add(event) {
  event.preventDefault();
  const number = digitsOf(now.number);
  const code = !/^[1-9]\d{4,14}$/.test(number) ? 'badNumber' : now.limits.numbers.includes(number) && 'isThere';
  if (!code) return void save({ add: number }, 'number', 'allowed-number');
  set({ problem: { place: 'number', code } });
  byKey('allowed-number')?.focus();
}

/** A number can be written again. How several begin is only written through the API, so it is asked first. */
function takeOff(entry) {
  // What is being saved closes the question when it ends.
  if (now.isBusy) return;
  if (!entry.endsWith('*')) return void save({ remove: entry }, 'list', 'list-title');
  set({ step: entry, problem: null });
  byKey('entry-keep')?.focus();
}

function row(entry, canChange) {
  const { allowed: texts } = t();
  const name = nameOf(entry);
  if (now.step === entry)
    return h(
      'div',
      { class: 'sure' },
      h('p', null, texts.sureBegins(name)),
      button('entry-keep', texts.cancel, 'plain', () => stay(`off-${entry}`), busy()),
      button('entry-off', texts.takeOff, 'stop', () => save({ remove: entry }, 'list', 'list-title'), busy()),
    );
  return h(
    'div',
    { class: 'label-row' },
    h('span', { class: 'label-name' }, name),
    canChange &&
      button(`off-${entry}`, texts.takeOff, 'bare', () => takeOff(entry), {
        ...busy(),
        'aria-label': `${texts.takeOff}: ${name}`,
      }),
  );
}

function adder() {
  const { allowed: texts } = t();
  const isWrong = now.problem?.place === 'number';
  return h(
    'form',
    { class: 'label-form', novalidate: true, onsubmit: add },
    h('label', { for: 'allowed-number' }, texts.number),
    h('input', {
      id: 'allowed-number',
      key: 'allowed-number',
      name: 'number',
      type: 'tel',
      autocomplete: 'off',
      value: now.number,
      'aria-invalid': isWrong && 'true',
      'aria-describedby': isWrong ? 'wrong-number' : 'allowed-help',
      oninput: ({ target }) => (now.number = target.value),
    }),
    problemIn('number') || h('p', { id: 'allowed-help', class: 'nothing' }, texts.numberHelp),
    h('div', { class: 'acts' }, h('button', { type: 'submit', class: 'go', key: 'allowed-add', ...busy() }, texts.add)),
  );
}

function list(canChange) {
  const { allowed: texts } = t();
  const { numbers } = now.limits;
  return [
    h('h3', { key: 'list-title', tabindex: '-1' }, texts.listTitle(numbers.length)),
    problemIn('list'),
    numbers.length
      ? h(
          'ul',
          { class: 'label-list' },
          numbers.map((entry) => h('li', null, row(entry, canChange))),
        )
      : h('p', { class: 'nothing' }, texts.nobody),
    canChange && adder(),
  ];
}

// ---- how many at once

function atOnce() {
  const { allowed: texts } = t();
  const { atOnce: current, most } = now.limits;
  if (most === 1 && current === 1) return h('p', { class: 'nothing' }, texts.onlyOne);
  // Whoever runs the server can have set more than what is let here.
  const options = [...Array(most).keys()].map((at) => at + 1);
  if (current > most) options.push(current);
  return h(
    'div',
    { class: 'at-once' },
    h('label', { for: 'at-once' }, texts.atOnce),
    h(
      'select',
      {
        id: 'at-once',
        key: 'at-once',
        disabled: now.isBusy,
        'aria-describedby': 'at-once-help',
        onchange: ({ target }) => save({ atOnce: Number(target.value) }, 'atOnce', 'at-once'),
      },
      options.map((one) => h('option', { value: String(one), selected: one === current }, String(one))),
    ),
    h('p', { id: 'at-once-help', class: 'nothing' }, texts.most(most)),
    problemIn('atOnce'),
  );
}

// ---- without the permission

function howToAllow() {
  const { allowed: texts, menu } = t();
  const guide = state.about?.links?.allowed;
  if (now.limits.canChange === null) return h('p', { class: 'locked' }, texts.tooOld);
  return h(
    'div',
    { class: 'locked' },
    h('p', null, texts.locked),
    h(
      'pre',
      { role: 'group', 'aria-label': texts.order },
      'POST /voip/settings/<instance>\n{"limits": {"instanceCanChange": true}}',
    ),
    guide && h('p', null, link(guide, [texts.guide, h('span', { class: 'unseen' }, ` (${menu.newTab})`)])),
  );
}

const readOnly = () => [
  h('p', { class: 'big' }, now.limits.isAnyone ? t().allowed.nowAnyone : t().allowed.nowList),
  !now.limits.isAnyone && list(false),
  h('p', { class: 'nothing' }, `${t().allowed.atOnceTitle}: ${now.limits.atOnce}`),
  howToAllow(),
];

const changeable = () => {
  const { isAnyone, numbers } = now.limits;
  const isAsking = now.step === 'anyone';
  return [
    choice(),
    problemIn('who'),
    isAsking && sureOfAnyone(),
    isAnyone && h('p', { class: 'nothing' }, t().allowed.kept(numbers.length)),
    !isAnyone && !isAsking && list(true),
    h('h3', null, t().allowed.atOnceTitle),
    atOnce(),
  ];
};

export function allowedPage() {
  const { allowed: texts, loading, retry } = t();
  const { limits, problem } = now;
  const again = () => {
    set({ problem: null });
    void load();
  };
  return [
    h('h2', { key: 'page-title', tabindex: '-1' }, texts.title),
    problemIn('page'),
    !limits && (problem ? button('allowed-again', retry, 'go', again) : h('p', { class: 'nothing' }, loading)),
    limits && (limits.isOff ? h('p', { class: 'big' }, texts.isOff) : limits.canChange ? changeable() : readOnly()),
  ];
}
