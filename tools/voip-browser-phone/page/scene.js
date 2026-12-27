// The film behind the phone. phone.js does not know: this reads what the page already says, and moves the camera.
import { KEYPAD_TEXTS } from './keypad-texts.js';
import { TEXTS } from './texts.js';

const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const isShown = (id) => !$(id).hidden;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const day = matchMedia('(prefers-color-scheme: light)');

// ---- which shot

const says = (state) => Object.values(TEXTS).some((texts) => texts.state[state] === $('call-state').textContent);
const isUnheard = () => $('mute').getAttribute('aria-pressed') === 'true' || $('call').hasAttribute('data-unheard');

function findShot() {
  if (isShown('ring')) return 'ring';
  if (isShown('call')) {
    if (isShown('call-time')) return isUnheard() ? 'muted' : 'talk';
    return says('ringing') ? 'ringing' : 'calling';
  }
  if (isShown('last') && isShown('dial') && !isPast) return 'over';
  if (isShown('dial') || isShown('microphone')) return 'wait';
  return 'enter';
}

function look() {
  if (isShown('ring') || isShown('call')) remember(isShown('ring') ? 'ring-number' : 'call-number');
  if (isShown('login')) forget();
  const shot = findShot();
  if (shot === 'over') offerAgain();
  const isOffered = shot === 'over' && isLastNumber();
  if ($('other').hidden === isOffered) $('other').hidden = !isOffered;
  if (root.dataset.shot !== shot) {
    root.dataset.shot = shot;
    shotAt = performance.now();
  }
  const line = isShown('dial') && $('place').disabled ? 'off' : 'on';
  if (root.dataset.line !== line) root.dataset.line = line;
}
let shotAt = 0;

// ---- after a call: the number is ready to call again, and the keys come back with the first digit

const field = $('number');
/** The dawn is over: they are dialing again. */
let isPast = false;
let lastNumber;

/** As phone.js reads what is written. */
const digits = (text = '') => text.replace(/\D/g, '').replace(/^00/, '');
const isLastNumber = () => !!digits(field.value) && digits(field.value) === digits(lastNumber);

/** The number of the call before goes away: "Missed call: B" and a button that calls A would be a trap. */
function remember(id) {
  isPast = false;
  const number = $(id).textContent;
  if (number !== lastNumber && isLastNumber()) field.value = '';
  lastNumber = number;
}

/** Whoever comes in next does not see who the one before was talking to. */
function forget() {
  field.value = '';
  lastNumber = undefined;
}

/** What was already written stays. Without a number that can be called there is nothing to offer. */
function offerAgain() {
  if (!field.value && /^\+\d+$/.test(lastNumber ?? '')) field.value = lastNumber;
}

function dialAgain() {
  isPast = true;
  look();
}
field.addEventListener('input', dialAgain);
$('other').addEventListener('click', () => {
  field.value = '';
  dialAgain();
  // Not to the field: it would open the keyboard of a mobile.
  document.querySelector('#keypad [tabindex="0"]')?.focus();
});

const name = () => ($('other').textContent = (KEYPAD_TEXTS[root.lang] ?? KEYPAD_TEXTS.en).other);
new MutationObserver(name).observe(root, { attributeFilter: ['lang'] });
name();

new MutationObserver(look).observe(document.querySelector('main'), {
  subtree: true,
  childList: true,
  attributeFilter: ['hidden', 'disabled', 'aria-pressed', 'data-unheard'],
});

// ---- the photos of the next shots: they have to be here before anybody calls

function warm() {
  root.dataset.warm = '';
  for (const image of document.querySelectorAll('.stage img[loading]')) {
    if (!image.getClientRects().length) continue;
    image.loading = 'eager';
    void image.decode().catch(() => undefined);
  }
}
const whenQuiet = (run) => (window.requestIdleCallback ? requestIdleCallback(run, { timeout: 2_000 }) : setTimeout(run, 300));
if (document.readyState === 'complete') whenQuiet(warm);
else addEventListener('load', () => whenQuiet(warm), { once: true });

// ---- snow, as in the landing: it falls alone, and with each ring it is shaken

const fields = [
  { canvas: document.querySelector('.snow.far'), flakes: 70, size: [0.8, 1.8], speed: 42 },
  { canvas: document.querySelector('.snow.near'), flakes: 40, size: [1.2, 2.9], speed: 88 },
].map(({ canvas, flakes, size: [small, big], speed }) => ({
  canvas,
  paint: canvas.getContext('2d'),
  big,
  speed,
  isFar: canvas.matches('.far'),
  flakes: Array.from({ length: flakes }, () => ({
    x: Math.random(),
    y: Math.random(),
    radius: small + Math.random() * (big - small),
    sway: Math.random() * Math.PI * 2,
  })),
}));
/** During a call the sound goes first: half of the frames. */
const CALM_MS = 30;
let frame = 0;
let before = 0;

/** From 0 to 1: how hard the box shakes the air. The two beeps of `ring`, in every three seconds. */
function gust(now) {
  if (root.dataset.shot !== 'ring') return 0;
  const second = ((now - shotAt) / 1_000) % 3;
  return second < 1.05 ? 1 : Math.max(0, 1 - (second - 1.05) / 0.8);
}

function draw({ canvas, paint, big, speed, flakes }, lapse, wind) {
  const { width, height } = canvas;
  paint.clearRect(0, 0, width, height);
  paint.fillStyle = '#fff';
  for (const flake of flakes) {
    const near = 0.6 + flake.radius / big;
    flake.y += (lapse * speed * near * (1 - 0.5 * wind)) / height;
    flake.sway += lapse * (0.8 + wind * 9);
    flake.x += (lapse * wind * 260 * near) / width;
    if (flake.y > 1.02) Object.assign(flake, { y: -0.02, x: Math.random() });
    if (flake.x > 1.03) flake.x = -0.03;
    paint.globalAlpha = 0.45 + 0.45 * (flake.radius / big);
    paint.beginPath();
    paint.arc(flake.x * width + Math.sin(flake.sway) * 10, flake.y * height, flake.radius, 0, Math.PI * 2);
    paint.fill();
  }
}

function fall(now) {
  frame = requestAnimationFrame(fall);
  if (isShown('call') && now - before < CALM_MS) return;
  const lapse = Math.min(50, now - before) / 1_000;
  before = now;
  const wind = gust(now);
  // Behind the close-up, which is only of the night, nobody sees the far one.
  const isHidden = !day.matches && ['talk', 'muted'].includes(root.dataset.shot);
  for (const field of fields) if (!isHidden || !field.isFar) draw(field, lapse, wind);
}

function run() {
  cancelAnimationFrame(frame);
  if (document.hidden) return;
  if (still.matches) for (const field of fields) draw(field, 0, 0);
  else frame = requestAnimationFrame(fall);
}

new ResizeObserver(() => {
  for (const { canvas } of fields) Object.assign(canvas, { width: canvas.clientWidth, height: canvas.clientHeight });
  if (still.matches) run();
}).observe(document.querySelector('.stage'));
document.addEventListener('visibilitychange', run);
still.addEventListener('change', run);

look();
run();
