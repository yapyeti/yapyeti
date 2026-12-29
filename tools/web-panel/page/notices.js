// What the person has to know, under the sign: the most important thing about the line, what just went wrong, and what they had
// written and has no place any more.
import { phoneTexts } from './call.js';
import { visit } from './crown.js';
import { at, button, byKey, h, link, paint } from './dom.js';
import { asIsNow, forgetMissed, seePerson } from './phone.js';
import { signOut, useHere } from './session.js';
import { isOwner, lineName, openChat, state, t, update } from './store.js';
import { moment, nameOf, problemText } from './words.js';

const one = (key, text, ...more) => h('div', { class: 'notice', key: `notice-${key}` }, h('p', null, text), more);

function lineNotice() {
  const { notice, connection } = t();
  const { status, view, about, line } = state;
  if (line === 'replaced') return one('line', notice.replaced, button('use-here', notice.useHere, 'plain', useHere));
  const name = lineName();
  if (name === 'offline') return one('line', notice.offline);
  if (name === 'noAnswer') return one('line', notice[status.yapyeti] ?? notice.unreachable);
  if (name === 'disconnected') {
    if (view === 'connection') return null;
    const text = [t().connection.closed[status.closed?.reason], status.closed ? '' : notice.disconnected]
      .filter(Boolean)
      .join(' ');
    return isOwner()
      ? one(
          'line',
          text || notice.disconnected,
          button('connect', notice.connect, 'plain', () => visit('connection')),
        )
      : one('line', `${text || notice.disconnected} ${connection.askOwner}`);
  }
  if (name === 'connected' && status.sending === 'stopped') {
    const href = about?.links?.sendLimits;
    if (!isOwner()) return one('line', notice.stoppedTeam);
    return one('line', notice.stoppedOwner, href && link(href, notice.howToResume));
  }
  return null;
}

/** Whoever waits for a call has to know that none will ring. What is over in a moment, or is of WhatsApp, is told elsewhere. */
const DEAF = ['lost', 'noEntry', 'disabled', 'noConnector', 'unreachable', 'refused'];
function phoneNotice() {
  const how = state.phone?.line;
  if (!DEAF.includes(how) || lineName() !== 'connected') return null;
  const { noCalls, lines } = t().call;
  return one('phone', `${noCalls} ${lines[how] ?? phoneTexts().line[how]}`);
}

function missedNotice([key, { chat, number, times, at: time }]) {
  const { call: texts, close } = t();
  const text = `${texts.missed(nameOf(asIsNow(chat) ?? { number }), times)} · ${moment(time)}`;
  const see = () => {
    forgetMissed(key);
    seePerson(chat);
    byKey('card-title')?.focus();
  };
  return one(
    `missed-${key}`,
    text,
    chat && button(`missed-see-${key}`, texts.seeCard, 'plain', see),
    button(`missed-close-${key}`, close, 'plain', () => forgetMissed(key)),
  );
}

function lostNotice(lost) {
  const { notice } = t();
  const copy = async ({ target }) => {
    await navigator.clipboard.writeText(lost.text).then(
      () => (target.textContent = notice.copied),
      () => getSelection().selectAllChildren(target.closest('.notice').querySelector('blockquote')),
    );
  };
  const away = () => {
    state.lost = state.lost.filter((other) => other !== lost);
    update('notices');
  };
  return one(
    'lost',
    notice[lost.kind](lost.name),
    h('blockquote', null, lost.text),
    button('lost-copy', notice.copy, 'plain', copy),
    button('lost-away', t().send.discard, 'plain', away),
  );
}

function leaveNotice() {
  const { notice } = t();
  const stay = () => {
    state.isAskedToLeave = false;
    update('notices');
    byKey('menu')?.focus();
  };
  return one(
    'leave',
    notice.leave,
    button('stay', notice.stay, 'plain', stay),
    button('leave-now', notice.leaveNow, 'plain', signOut),
  );
}

export function paintNotices() {
  const { session, language, line, status, view, about, problem, lost, role, isAskedToLeave, missed } = state;
  if (!session) return paint(at('notices'), null, () => null);
  const isArriving = status?.history?.isArriving && lineName() === 'connected';
  // Each step of it would be said aloud.
  const percent = isArriving ? status.history.percent : undefined;
  const sign = [
    language,
    role,
    line,
    lineName(),
    status?.closed,
    status?.sending,
    status?.yapyeti,
    view,
    about?.links,
    problem,
    lost,
    isAskedToLeave,
    isArriving,
    percent,
    state.phone?.line,
    [...missed].map(([key, { chat, number, times, at: time }]) => [
      key,
      nameOf(asIsNow(chat) ?? { number }),
      times,
      time,
    ]),
  ];
  paint(at('notices'), sign, () => {
    const close = () => {
      state.problem = null;
      update('notices');
    };
    return [
      isAskedToLeave && leaveNotice(),
      lineNotice(),
      phoneNotice(),
      [...missed].reverse().map(missedNotice),
      problem && one('problem', problemText(problem), button('problem-close', t().close, 'plain', close)),
      lost.map(lostNotice),
      isArriving && !openChat() && one('history', t().notice.history(percent)),
    ];
  });
}
