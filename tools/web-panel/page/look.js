// The logo, and the language and the theme, which are of the browser and stay in it.
import { button, h } from './dom.js';
import { state, t, update } from './store.js';
import { TEXTS } from './texts.js';

export const theme = () => document.documentElement.dataset.theme;

/** Each one is for what it has behind, which the style knows: the theme, and if the sign is lit. */
export const logo = (name) => [
  h('img', { class: 'on-light', src: '/logo-light.svg', alt: '', width: 144, height: 30 }),
  h('img', { class: 'on-dark', src: '/logo-dark.svg', alt: '', width: 144, height: 30 }),
  h('span', { class: 'unseen' }, name),
];

function setTheme(next) {
  localStorage.setItem('panel-theme', next);
  document.documentElement.dataset.theme = next;
  update();
}

function setLanguage(next) {
  localStorage.setItem('panel-language', next);
  state.language = next;
  update();
}

/** `then` wraps what is done, for a menu to close. */
export function themeButton(className, then = (work) => work) {
  const next = theme() === 'light' ? 'dark' : 'light';
  return button(
    'theme',
    t().menu[next],
    className,
    then(() => setTheme(next)),
  );
}

/** One for each language that is not the one that is seen, in its own words. */
export const languageButtons = (className, then = (work) => work) =>
  Object.keys(TEXTS)
    .filter((one) => one !== state.language)
    .map((one) =>
      button(
        `language-${one}`,
        TEXTS[one].name,
        className,
        then(() => setLanguage(one)),
        { lang: one },
      ),
    );
