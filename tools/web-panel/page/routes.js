// Where the person is. The back button of the browser, which is the one that is used in a phone, goes to the place before. The
// address does not change: the id of a chat only works while the service runs.
import { openConversation } from './load.js';
import { state, update } from './store.js';

const HOME = { view: 'inbox', pane: 'list', openId: null };
const where = () => ({ view: state.view, pane: state.pane, openId: state.openId });

/** Only here, and not in the history of the browser, which another person can see. */
let places = [HOME];
let now = 0;

export function startAgain() {
  places = [HOME];
  now = 0;
  history.replaceState({ place: 0 }, '');
}

function show(place) {
  const { view, pane } = place;
  Object.assign(state, { isMenuOpen: false, isChoosingLabel: false, labelEdit: null, problem: null, view, pane });
  openConversation(place.openId);
  update();
}

export function go(change) {
  const place = { ...where(), ...change };
  if (JSON.stringify(place) !== JSON.stringify(where())) {
    places = [...places.slice(0, now + 1), place];
    now = places.length - 1;
    history.pushState({ place: now }, '');
  }
  show(place);
}

addEventListener('popstate', ({ state: found }) => {
  now = places[found?.place] ? found.place : 0;
  show(places[now]);
});
