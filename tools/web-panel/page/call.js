// The call, over the card: the sign with who it is, the scene with how it goes, and what can be done. And the buttons to call,
// which are in the card and in the head of the chat.
import { TEXTS as PHONE_TEXTS } from '../../voip-browser-phone/page/texts.js';
import { visit } from './crown.js';
import { at, button, byKey, h, paint } from './dom.js';
import { labelsOf } from './labels.js';
import {
  answer,
  asIsNow,
  callTo,
  canCall,
  closeCall,
  decline,
  hangUpCall,
  isBusy,
  noteCall,
  ringOf,
  seePerson,
  sound,
  toggleMute,
  turnSoundOn,
} from './phone.js';
import { isOwner, lineName, state, t } from './store.js';
import { clock, nameOf, numberOf } from './words.js';

/** What the phone says of a call, in its own words. A language that it does not have goes in English. */
export const phoneTexts = () => PHONE_TEXTS[state.language] ?? PHONE_TEXTS.en;

const root = at('call');
const sign = h('div', { class: 'sign' });
const scene = h('div', { class: 'scene' });
const actions = h('div', { class: 'actions' });
// On a phone the header, with the logo, goes away in a chat and in a card. Here is its Y.
const brand = h('img', { class: 'call-brand', src: '/logo-light.svg', alt: '', width: 30, height: 30 });
root.append(sign, scene, brand, actions);

/** Whoever uses the keyboard would go back to the top of the page when what they pressed goes away. */
const focusLost = (hadFocus) => hadFocus && document.activeElement === document.body && byKey('call-state')?.focus();

export function paintCall() {
  const ring = ringOf();
  const shown = ring ?? state.call;
  const hadFocus = root.contains(document.activeElement);
  root.hidden = !shown || !state.session;
  sound.tone(toneOf(ring));
  document.title = ring ? `☎ ${nameOfCall(ring)}` : t().title;
  if (root.hidden) {
    // Hidden is not gone: whoever comes in next could look for them.
    for (const part of [sign, scene, actions]) paint(part, null, () => null);
    // From where they can call again: the one that is seen takes it.
    if (hadFocus) for (const key of ['call-chat', 'call']) byKey(key)?.focus();
    return;
  }
  root.setAttribute('aria-label', t().call.label);
  root.dataset.light = lightOf(ring);
  root.dataset.shot = shotOf(ring);
  paintSign(shown);
  paintScene(ring);
  paintActions(ring);
  focusLost(hadFocus);
}

function toneOf(ring) {
  if (ring) return 'ring';
  const { direction, state: now } = state.call ?? {};
  return direction === 'outgoing' && now === 'ringing' ? 'ringback' : undefined;
}

/** Lit while both hear each other. */
function lightOf(ring) {
  if (!ring && state.call.state === 'ended') return 'off';
  if (!ring && state.call.state === 'active') return state.call.isMuted || state.call.isUnheard ? 'off' : 'on';
  return 'half';
}
const shotOf = (ring) => (ring ? 'ring' : { active: 'talk', ended: 'over' }[state.call.state]) ?? 'calling';

const personOf = ({ chat, number }) => asIsNow(chat) ?? { number };
const nameOfCall = (one) => nameOf(personOf(one));

function paintSign(shown) {
  const { chat } = shown;
  const person = personOf(shown);
  const name = nameOf(person);
  const number = person.name && numberOf(person.number ?? shown.number);
  const labels = labelsOf(person).map((label) => label.name);
  paint(sign, [state.language, name, number, labels, chat?.id], () => [
    chat
      ? button('call-who', name, 'caller', () => seePerson(chat), {
          'aria-label': `${name}. ${t().call.seeCard}`,
          title: t().call.seeCard,
        })
      : h('p', { class: 'caller' }, name),
    number && h('p', { class: 'caller-number' }, number),
    labels.length > 0 && h('p', { class: 'caller-labels' }, labels.join(' · ')),
  ]);
}

function endText({ reason }) {
  const texts = phoneTexts();
  // In the panel it is known who can change it, and the phone does not know who asks.
  if (reason === 'notAllowed') return isOwner() ? t().call.notAllowed : `${t().call.notAllowed}. ${t().call.askOwner}`;
  return reason === 'noLine' ? t().call.noLine : (texts.ended[reason] ?? texts[reason] ?? texts.ended.connection);
}

/** @returns {string} how it goes, in one line */
function stateText(ring) {
  const texts = phoneTexts();
  if (ring) return texts.incoming;
  const { state: now, ring: ended, direction, isMuted, seconds } = state.call;
  if (ended) return t().call.rings[ended];
  if (now === 'ended') return seconds ? `${endText(state.call)} · ${clock(seconds)}` : endText(state.call);
  if (now === 'active') return isMuted ? texts.state.muted : texts.state.active;
  return now === 'calling' && direction === 'incoming' ? texts.state.answering : texts.state[now];
}

/** Why the one that rings goes on ringing after this page answered, or declined. */
function whyItRings({ id, problem }) {
  const { microphone, call } = state;
  if (problem) return t().call.goesOn[problem];
  if (microphone) return phoneTexts()[microphone];
  return call?.id === id && call.state === 'ended' ? endText(call) : undefined;
}

const secondsOf = ({ since }) => (Date.now() - since) / 1_000;

function paintScene(ring) {
  const text = stateText(ring);
  const isActive = !ring && state.call.state === 'active';
  const problem = ring ? whyItRings(ring) : isActive && state.call.isUnheard && phoneTexts().micLost;
  const isSilent = Boolean(ring) && !sound.isOn;
  paint(scene, [state.language, text, isActive, problem, isSilent], () => [
    h('p', { class: 'call-state', key: 'call-state', tabindex: '-1' }, text),
    isActive && h('p', { class: 'time', role: 'timer', 'aria-live': 'off' }, clock(secondsOf(state.call))),
    problem && h('p', { class: 'bad', role: 'alert' }, problem),
    isSilent && button('call-sound', phoneTexts().micSoundButton, 'plain', turnSoundOn),
  ]);
}

function paintActions(ring) {
  const texts = phoneTexts();
  const { call } = state;
  if (ring) {
    paint(actions, [state.language, 'ring', ring.id, ring.isDeclining], () => [
      button('call-decline', texts.decline, 'stop', () => decline(ring.id), { disabled: ring.isDeclining }),
      button('call-answer', texts.answer, 'go', () => answer(ringOf() ?? ring)),
    ]);
    return;
  }
  const isEnded = call.state === 'ended';
  const isActive = call.state === 'active';
  const canAllow = isEnded && call.reason === 'notAllowed' && isOwner();
  const sure = [state.language, call.own, isEnded, canAllow, isActive, call.isBrief, call.isMuted, Boolean(call.chat)];
  paint(actions, sure, () => {
    if (call.isBrief) return null;
    if (isEnded)
      return [
        canAllow && button('call-allow', t().menu.calls, 'plain', seeAllowed),
        call.chat && button('call-note', t().call.note, 'plain', noteCall),
        button('call-close', t().close, 'plain', closeCall),
      ];
    return [
      isActive &&
        button('call-mute', texts.mute, 'mute', toggleMute, { 'aria-pressed': String(Boolean(call.isMuted)) }),
      button('call-hang', texts.hangUp, 'stop', hangUpCall),
    ];
  });
}

/** Closed first: it is over the page where it is changed. */
function seeAllowed() {
  closeCall();
  visit('allowed');
}

setInterval(() => {
  const time = state.call?.state === 'active' && root.querySelector('.time');
  if (time) time.textContent = clock(secondsOf(state.call));
}, 500);

// ---- to call from the card and from the chat

/** Why a person cannot be called now, or nothing. */
function whyNot(chat) {
  const { call: texts } = t();
  if (!chat.number) return texts.noNumber;
  if (isBusy() || canCall()) return undefined;
  const { line } = state.phone;
  const why = lineName() === 'connected' ? (texts.lines[line] ?? phoneTexts().line[line]) : phoneTexts().line.offline;
  return `${texts.cannot} ${why}`;
}

/** What `callButton` depends on, for who paints it. */
export const signOfCall = (chat) => state.phone && chat && !chat.isGroup && [whyNot(chat), isBusy(), chat.number];

/** Only with a phone, and for people. `key` is of the place where it is. */
export function callButton(key, chat, className) {
  if (!state.phone || !chat || chat.isGroup) return null;
  const why = whyNot(chat);
  return button(key, t().call.call, className, () => callTo(chat), {
    disabled: Boolean(why) || isBusy(),
    title: why,
  });
}
export const whyNoCall = (chat) => (state.phone && chat && !chat.isGroup ? whyNot(chat) : undefined);
