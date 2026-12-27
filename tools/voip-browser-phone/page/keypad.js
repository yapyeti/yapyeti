// The keypad on the screen. It writes in the field of the number as a person would, and phone.js does not know.
import { KEYPAD_TEXTS } from './keypad-texts.js';
import { TEXTS } from './texts.js';

const HOLD_MS = 600;
const KEYBOARD_PX = 150; // less than this is the bar of the browser, not a keyboard
const COLUMNS = 3;

const root = document.documentElement;
const field = document.getElementById('number');
const place = document.getElementById('place');
const keypad = document.getElementById('keypad');
const erase = document.getElementById('erase');
const keys = [...keypad.querySelectorAll('button')];

// ---- writing

/** With the cursor in the field, there. Otherwise at the end: giving it the focus would open the keyboard of a mobile. */
function replace(text, isErasing) {
  const { value } = field;
  const isWriting = document.activeElement === field;
  const end = isWriting ? field.selectionEnd : value.length;
  let start = isWriting ? field.selectionStart : value.length;
  if (isErasing && start === end) start = Math.max(0, start - 1);
  field.value = value.slice(0, start) + text + value.slice(end);
  if (isWriting) field.setSelectionRange(start + text.length, start + text.length);
  else field.scrollLeft = field.scrollWidth;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

let holding;
let isAllErased = false;

erase.addEventListener('pointerdown', () => {
  isAllErased = false;
  holding = setTimeout(() => {
    field.value = '';
    replace('');
    isAllErased = true;
  }, HOLD_MS);
});
for (const end of ['pointerup', 'pointerleave', 'pointercancel']) erase.addEventListener(end, () => clearTimeout(holding));

keypad.addEventListener('click', ({ target, detail }) => {
  const key = target.closest('button');
  if (!key) return;
  if (key !== erase) return replace(key.textContent);
  // The click that ends a long press has nothing left to erase. From the keyboard, `detail` is 0.
  if (!isAllErased || detail === 0) replace('', true);
  isAllErased = false;
});
// The cursor stays where it was, and Enter goes on calling instead of repeating the last key.
keypad.addEventListener('mousedown', (event) => event.preventDefault());

// ---- with the keyboard: one stop, and the arrows inside

function stopAt(key) {
  for (const one of keys) one.tabIndex = one === key ? 0 : -1;
}

keypad.addEventListener('keydown', (event) => {
  // Alt and an arrow go back in the browser.
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS }[event.key];
  const next = step && keys[keys.indexOf(document.activeElement) + step];
  if (!step) return;
  event.preventDefault();
  if (!next) return;
  stopAt(next);
  next.focus();
});

// ---- somebody calls: the ring takes the place of the field, and the focus would be lost with it

const ring = document.getElementById('ring');
new MutationObserver(() => {
  // Not to "Answer": whoever was writing could answer with the next key.
  if (!ring.hidden && document.getElementById('dial').contains(document.activeElement)) document.getElementById('ring-title').focus();
}).observe(ring, { attributeFilter: ['hidden'] });

// ---- the microphone stopped: phone.js only says it with a text, and the light of the call has to go off

const notice = document.getElementById('notice');
new MutationObserver(() => {
  const isUnheard = !notice.hidden && Object.values(TEXTS).some(({ micLost }) => micLost === notice.textContent);
  document.getElementById('call').toggleAttribute('data-unheard', isUnheard);
}).observe(notice, { attributeFilter: ['hidden'], childList: true });

// ---- the keyboard of a mobile: it covers half of the screen, and these keys would push "Call" under it

function noticeKeyboard() {
  const { height, scale } = window.visualViewport;
  const isOpen = window.innerHeight - height * scale > KEYBOARD_PX;
  if (isOpen === root.hasAttribute('data-keyboard')) return;
  root.toggleAttribute('data-keyboard', isOpen);
  if (isOpen && document.activeElement === field) place.scrollIntoView({ block: 'nearest' });
}
window.visualViewport?.addEventListener('resize', noticeKeyboard);

// ---- names

function name() {
  const texts = KEYPAD_TEXTS[root.lang] ?? KEYPAD_TEXTS.en;
  keypad.setAttribute('aria-label', texts.keypad);
  erase.setAttribute('aria-label', texts.erase);
  erase.title = texts.erase;
}
// phone.js writes the language there.
new MutationObserver(name).observe(root, { attributeFilter: ['lang'] });

stopAt(keys[0]);
name();
keypad.hidden = false;
