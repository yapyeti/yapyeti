// Starts the page. Each part of it is painted by its own file, from what `store.js` knows.
import { paintCall } from './call.js';
import { paintCard } from './card.js';
import { paintCompose } from './compose.js';
import { paintHead, paintLog } from './conversation.js';
import { paintCrown } from './crown.js';
import { paintFilters, paintRows } from './list.js';
import { paintLogin } from './login.js';
import { paintNotices } from './notices.js';
import { paintEmpty, paintPage } from './pages.js';
import { startAgain } from './routes.js';
import { start } from './session.js';
import { register, update } from './store.js';

register({
  login: paintLogin,
  crown: paintCrown,
  notices: paintNotices,
  filters: paintFilters,
  rows: paintRows,
  head: paintHead,
  log: paintLog,
  compose: paintCompose,
  call: paintCall,
  card: paintCard,
  empty: paintEmpty,
  page: paintPage,
});
// The place of before is not in the memory of a page that was loaded again.
startAgain();
update();
void start();
