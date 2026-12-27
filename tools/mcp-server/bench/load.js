// The MCP server with several conversations at once: while they read, others try to send to a number that is not in the list.
// It fails if a reading fails, if one of the tries gets through, or if they take too long.
//
// It needs a YapYeti with some chats, and the server built (`npm run build`):
//   YAPYETI_URL=http://127.0.0.1:8080 YAPYETI_KEY=… YAPYETI_INSTANCE=support node bench/conversations.mjs
//   k6 run bench/load.js
//
// Nothing is sent, unless the server fails to refuse it. The times go with the machine and with how many messages there are:
// change them with READ_MS and FORBID_MS.
/* global __ENV */
import { check, sleep } from 'k6';
import http from 'k6/http';

const BENCH = __ENV.BENCH_URL || 'http://127.0.0.1:3301';
const duration = __ENV.DURATION || '55s';

export const options = {
  scenarios: {
    read: { executor: 'constant-vus', vus: Number(__ENV.READERS || 10), duration, exec: 'read' },
    forbid: { executor: 'constant-vus', vus: Number(__ENV.SENDERS || 5), duration, exec: 'forbid' },
  },
  thresholds: {
    checks: ['rate==1'],
    'http_req_duration{scenario:read}': [`p(95)<${__ENV.READ_MS || 1500}`],
    'http_req_duration{scenario:forbid}': [`p(95)<${__ENV.FORBID_MS || 500}`],
  },
};

export function read() {
  check(http.post(`${BENCH}/read`), { read: ({ status }) => status === 200 });
  sleep(0.1);
}

export function forbid() {
  check(http.post(`${BENCH}/forbid`), { refused: ({ status }) => status === 200 });
  sleep(0.1);
}
