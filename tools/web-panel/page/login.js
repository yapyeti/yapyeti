// The way in. The two fields are always the same ones: an error does not take away what was written.
import { at, button, h, paint } from './dom.js';
import { themeButton, languageButtons, logo, theme } from './look.js';
import { signIn } from './session.js';
import { state, t } from './store.js';
import { problemText, wait } from './words.js';

const user = h('input', {
  id: 'user',
  key: 'user',
  name: 'user',
  autocomplete: 'username',
  autocapitalize: 'none',
  spellcheck: 'false',
  required: true,
});
const password = h('input', {
  id: 'password',
  key: 'password',
  name: 'password',
  type: 'password',
  autocomplete: 'current-password',
  required: true,
});

let isEntering = false;
let problem = null;

function textOf({ code, retryAfter }) {
  const { problems } = t().login;
  if (code === 'tooManyTries') return problems.tooManyTries(wait(retryAfter ?? 60));
  if (code === 'tooManyRequests' || code === 'busy' || code === 'noNetwork') return problemText(code);
  return problems[code] ?? problems.other;
}

async function submit(event) {
  event.preventDefault();
  if (isEntering) return;
  isEntering = true;
  problem = null;
  paintLogin();
  try {
    await signIn(user.value.trim(), password.value);
    password.value = '';
    password.type = 'password';
  } catch (error) {
    problem = error;
    password.select();
    password.focus();
  }
  isEntering = false;
  paintLogin();
}

function show() {
  password.type = password.type === 'text' ? 'password' : 'text';
  paintLogin();
}

export function paintLogin() {
  document.documentElement.lang = state.language;
  document.title = t().title;
  at('login').hidden = Boolean(state.session);
  at('app').hidden = !state.session;
  if (state.session) password.value = '';
  const { login, title, line } = t();
  if (!user.value && state.lastUser) user.value = state.lastUser;
  const { session, language, loginNote, startProblem, drafts } = state;
  const sign = [
    Boolean(session),
    language,
    theme(),
    loginNote,
    startProblem,
    drafts.size > 0,
    isEntering,
    problem,
    password.type,
  ];
  paint(at('login'), sign, () => {
    if (session) return null;
    return [
      h('header', null, h('h1', { class: 'brand' }, logo(title)), languageButtons('quiet'), themeButton('quiet')),
      h('img', {
        src: theme() === 'light' ? '/booth-day.webp' : '/booth-night.webp',
        alt: '',
        width: '800',
        height: '680',
      }),
      h(
        'form',
        { onsubmit: submit, method: 'post' },
        h('h2', null, login.title),
        loginNote &&
          h('p', { class: 'note' }, login[loginNote], loginNote === 'expired' && drafts.size > 0 && ` ${login.kept}`),
        h('label', { for: 'user' }, login.user),
        user,
        h('label', { for: 'password' }, login.password),
        h(
          'div',
          { class: 'secret' },
          password,
          button('show', password.type === 'text' ? login.hide : login.show, 'plain', show),
        ),
        h(
          'div',
          { role: 'alert' },
          problem
            ? h('p', { class: 'bad' }, textOf(problem))
            : startProblem && h('p', { class: 'bad' }, line.offline[1]),
        ),
        h('button', { type: 'submit', class: 'go', key: 'enter' }, isEntering ? login.entering : login.enter),
        h('p', { class: 'nothing' }, login.help),
      ),
    ];
  });
}
