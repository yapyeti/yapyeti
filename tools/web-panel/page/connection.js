// The page of the connection of WhatsApp. A team sees how it is; an owner links the phone, with a QR or a code, and starts it again.
import { askJson, post } from './api.js';
import { visit } from './crown.js';
import { button, byKey, h, say } from './dom.js';
import { isOwner, lineName, state, t, update } from './store.js';
import { numberOf, problemText } from './words.js';

const QR_S = 5;
const WAITING_S = 3;
const PASSING = ['noNetwork', 'busy', 'tooManyRequests', 'unreachable', 'failed'];
const IS_IMAGE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

/** What the person is doing: nothing, `sure` (of starting again), `qr`, `code` or `done`. With `isOver`, nothing is asked any more. */
const START = {
  step: null,
  qr: null,
  code: null,
  number: '',
  error: null,
  isBusy: false,
  isCopied: false,
  isOver: false,
};
let now = { ...START };
let turn = 0;
let timer;

export const connectionSign = () => [now, lineName(), state.status, state.session?.role];

function set(change) {
  Object.assign(now, change);
  update('page');
}

/** Nothing asks for a QR if nobody looks at it. */
export function leaveConnection() {
  if (!now.step && !now.error) return;
  stopAsking();
  now = { ...START };
}

function stopAsking() {
  turn++;
  clearTimeout(timer);
}

/** The phone read it: the event says so before any answer. */
export function seeConnection() {
  if (lineName() !== 'connected' || (now.step !== 'qr' && now.step !== 'code')) return;
  stopAsking();
  now = { ...START, step: 'done' };
  say(t().connection.done);
  setTimeout(() => byKey('page-title')?.focus());
}

// ---- asking for the QR or the code

function askFor(number) {
  stopAsking();
  const mine = turn;
  const again = (seconds) => (timer = setTimeout(run, seconds * 1_000));
  async function run() {
    if (document.hidden) return again(1);
    try {
      const found = await askJson('connection/connect', { method: 'POST', body: number ? { number } : {} });
      if (turn !== mine) return;
      if (found.state === 'qr') {
        // Without a number, or with an answer that comes from before.
        if (!number) set({ qr: IS_IMAGE.test(found.qr) ? found.qr : null, error: null });
        again(number ? WAITING_S : QR_S);
      } else if (found.state === 'code') {
        set({ code: String(found.code), error: null, isBusy: false });
        // In a small phone it is under the form.
        document.querySelector('.code')?.scrollIntoView({ block: 'center' });
      } else if (found.state === 'connected') set({ isBusy: false, qr: null });
      else again(WAITING_S);
    } catch ({ code, retryAfter }) {
      if (turn !== mine) return;
      const isPassing = PASSING.includes(code);
      set({ error: code, qr: null, isOver: !isPassing, isBusy: isPassing && now.isBusy });
      if (isPassing) again(retryAfter ?? QR_S);
    }
  }
  void run();
}

function showQr() {
  set({ ...START, step: 'qr' });
  askFor();
  byKey('use-code')?.focus();
}

function useCode() {
  stopAsking();
  set({ ...START, step: 'code' });
  byKey('number')?.focus();
}

/** As a person writes it: with a plus, spaces or the 00 of a call to another country. */
const digitsOf = (text) => text.replace(/[\s().-]/g, '').replace(/^(\+|00)/, '');

function getCode(event) {
  event.preventDefault();
  if (now.isBusy) return;
  const number = digitsOf(now.number);
  if (!/^[1-9]\d{4,14}$/.test(number)) {
    set({ error: 'badNumber' });
    return byKey('number').focus();
  }
  set({ error: null, code: null, isBusy: true });
  askFor(number);
}

async function restart() {
  set({ isBusy: true, error: null });
  try {
    await post('connection/restart');
    set({ ...START });
  } catch ({ code }) {
    set({ ...START, error: code });
  }
  byKey('page-title')?.focus();
}

// ---- what is seen

const problem = () =>
  now.error && h('p', { class: 'bad', role: 'alert' }, problemText(now.error, t().connection.problems));

function connected() {
  const texts = t().connection;
  const { account, history } = state.status;
  const isDone = now.step === 'done';
  const sure = () => {
    set({ step: 'sure', error: null });
    byKey('restart-now')?.focus();
  };
  const cancel = () => {
    set({ step: null });
    byKey('restart')?.focus();
  };
  return [
    h('p', { class: 'big' }, isDone ? texts.done : t().line.connected[1]),
    account && h('p', null, account.name, account.name && account.number && h('br'), numberOf(account.number)),
    history?.isArriving && h('p', { class: 'nothing' }, texts.history(history.percent)),
    problem(),
    isDone && button('to-inbox', texts.toInbox, 'go', () => visit('inbox')),
    isOwner() && !isDone && now.step !== 'sure' && button('restart', texts.restart, 'plain', sure),
    isOwner() &&
      now.step === 'sure' &&
      h(
        'div',
        { class: 'sure' },
        h('p', null, texts.sure),
        button('restart-now', now.isBusy ? t().loading : texts.restartNow, 'stop', restart, { disabled: now.isBusy }),
        button('cancel', texts.cancel, 'plain', cancel),
      ),
  ];
}

const steps = (last) =>
  h(
    'ol',
    null,
    [...t().connection.steps, last].filter(Boolean).map((one) => h('li', null, one)),
  );

function qrStep() {
  const texts = t().connection;
  return h(
    'div',
    { class: 'linking' },
    h('div', { class: 'told' }, steps(texts.scanStep), button('use-code', texts.useCode, 'plain', useCode)),
    h(
      'div',
      null,
      h(
        'div',
        { class: 'qr', 'aria-busy': String(!now.qr && !now.isOver) },
        now.isOver && button('qr-again', t().retry, 'go', showQr),
        now.isOver
          ? null
          : now.qr
            ? h('img', { src: now.qr, alt: texts.qr, width: '260', height: '260' })
            : h('p', null, t().loading),
      ),
      h('p', { class: 'nothing' }, texts.qrHelp),
    ),
  );
}

function codeStep() {
  const texts = t().connection;
  const copy = () =>
    navigator.clipboard.writeText(now.code).then(
      () => set({ isCopied: true }),
      () => getSelection().selectAllChildren(document.querySelector('.code')),
    );
  const half = Math.ceil((now.code?.length ?? 0) / 2);
  return h(
    'div',
    { class: 'linking' },
    h('div', { class: 'told' }, steps(texts.codeStep), button('back-to-qr', texts.backToQr, 'plain', showQr)),
    h(
      'form',
      { class: 'number', onsubmit: getCode },
      h('label', { for: 'number' }, texts.number),
      h('input', {
        id: 'number',
        key: 'number',
        name: 'number',
        type: 'tel',
        autocomplete: 'off',
        value: now.number,
        'aria-describedby': 'number-help',
        oninput: ({ target }) => (now.number = target.value),
      }),
      h('p', { id: 'number-help', class: 'nothing' }, texts.numberHelp),
      h('button', { type: 'submit', class: now.code ? 'plain' : 'go', key: 'get-code' }, texts.getCode),
      h(
        'div',
        { role: 'status' },
        now.isBusy && h('p', null, texts.preparing),
        now.code && [
          h('p', null, `${texts.code}:`),
          h('p', { class: 'code' }, h('span', null, now.code.slice(0, half)), h('span', null, now.code.slice(half))),
        ],
      ),
      now.code && button('copy-code', now.isCopied ? texts.copied : texts.copy, 'plain', copy),
    ),
  );
}

function notConnected(line) {
  const texts = t().connection;
  const { status } = state;
  const isLinking = now.step === 'qr' || now.step === 'code';
  const canLink = isOwner() && (line === 'disconnected' || line === 'connecting');
  return [
    h('p', { class: 'big' }, t().line[line][1]),
    line === 'disconnected' && !isLinking && status.closed && h('p', null, texts.closed[status.closed.reason]),
    line === 'noAnswer' && h('p', null, t().notice[status.yapyeti] ?? t().notice.unreachable),
    line === 'disconnected' && !isOwner() && h('p', null, texts.askOwner),
    problem(),
    canLink &&
      !isLinking && [
        line === 'disconnected' && steps(),
        h(
          'div',
          { class: 'ways' },
          button('show-qr', texts.showQr, line === 'disconnected' ? 'go' : 'plain', showQr),
          button('use-code', texts.useCode, 'plain', useCode),
        ),
      ],
    canLink && now.step === 'qr' && qrStep(),
    canLink && now.step === 'code' && codeStep(),
  ];
}

export function connectionPage() {
  const line = lineName();
  return [
    h('h2', { key: 'page-title', tabindex: '-1' }, t().connection.title),
    line === 'connected' ? connected() : notConnected(line),
  ];
}
