// How much time the client adds to a request, with 1, 10 and 50 at once. It fails over 10 %.
//
// `control_ratio` compares the direct request with itself. If it fails, the machine is too busy to measure 10 %, and that
// stage says nothing: free the machine, or give it more time with STAGE_SECONDS.
//
// It needs a YapYeti with an instance, and the client built (`npm run build`):
//   YAPYETI_URL=http://127.0.0.1:8080 YAPYETI_KEY=… YAPYETI_INSTANCE=support node bench/server.mjs
//   k6 run bench/overhead.js
//
// It only reads the state of the instance: nothing is sent.
/* global __ENV */
import { check, sleep } from 'k6';
import http from 'k6/http';
import { Gauge } from 'k6/metrics';

const BENCH = __ENV.BENCH_URL || 'http://127.0.0.1:3300';
const SECONDS = Number(__ENV.STAGE_SECONDS || 18);
const PAUSE = 3;
const AT_ONCE = [1, 10, 50];

const overhead = new Gauge('client_ratio');
const control = new Gauge('control_ratio');
const direct = new Gauge('direct_ms');
const client = new Gauge('client_ms');
const batches = new Gauge('batches');

const scenarios = {};
const thresholds = { checks: ['rate==1'] };
AT_ONCE.forEach((vus, i) => {
  const startTime = i * (SECONDS + PAUSE);
  scenarios[`with_${vus}`] = {
    executor: 'constant-vus',
    vus,
    duration: `${SECONDS}s`,
    startTime: `${startTime}s`,
    gracefulStop: '2s',
    env: { AT_ONCE: String(vus) },
  };
  // One reader for each stage, once it has ended.
  scenarios[`result_${vus}`] = {
    executor: 'shared-iterations',
    vus: 1,
    iterations: 1,
    exec: 'result',
    startTime: `${startTime + SECONDS + 1}s`,
    env: { AT_ONCE: String(vus) },
  };
  thresholds[`client_ratio{at_once:${vus}}`] = ['value<=1.10'];
  thresholds[`control_ratio{at_once:${vus}}`] = ['value>=0.95', 'value<=1.05'];
  for (const name of ['direct_ms', 'client_ms', 'batches']) thresholds[`${name}{at_once:${vus}}`] = ['value>0'];
});
export const options = { scenarios, thresholds };

export default function () {
  check(http.post(`${BENCH}/ask?at_once=${__ENV.AT_ONCE}`), { answered: ({ status }) => status === 200 });
}

export function result() {
  const answer = http.get(`${BENCH}/result`);
  check(answer, { measured: ({ status }) => status === 200 });
  const stage = answer.json();
  const tags = { at_once: __ENV.AT_ONCE };
  overhead.add(stage.ratio, tags);
  control.add(stage.control, tags);
  direct.add(stage.direct, tags);
  client.add(stage.client, tags);
  batches.add(stage.batches, tags);
  sleep(0.1);
}
