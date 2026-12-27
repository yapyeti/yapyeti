// An ordinary day at a steady pace, with some webhooks that are slow or never answer. run.mjs watches the memory, the connections and the descriptors meanwhile.
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

import { DURATION, measures, onlyTheBench, plan, post, sendText, SINK, summaryTrendStats } from './common.js';

const instances = plan.instances.slice(0, 15);
const sending = new Trend('sending', true);
const reading = new Trend('reading', true);
const failed = new Counter('failed');
const accepted = new Counter('accepted');

const steady = (run, rate) => ({
  executor: 'constant-arrival-rate',
  exec: run,
  rate,
  duration: DURATION,
  preAllocatedVUs: 20,
  maxVUs: 100,
});
export const options = {
  summaryTrendStats,
  discardResponseBodies: true,
  scenarios: { sends: steady('send', 5), reads: steady('read', 2) },
};

export function setup() {
  onlyTheBench();
  http.post(`${SINK}/reset`);
}
export const teardown = () => void http.post(`${SINK}/release`);

const turn = () => instances[exec.scenario.iterationInTest % instances.length];
function measured(metric, answer, expected) {
  metric.add(answer.timings.duration);
  if (answer.status !== expected) failed.add(1);
}
export function send() {
  const answer = sendText(turn());
  measured(sending, answer, 201);
  if (answer.status === 201) accepted.add(1);
}
export function read() {
  const { name, token } = turn();
  measured(reading, post(`chat/findMessages/${name}`, token, { page: 1, offset: 50 }), 200);
}

export const handleSummary = measures((value) => ({
  'soak: send p95': value('sending', 'p(95)'),
  'soak: read p95': value('reading', 'p(95)'),
  accepted: value('accepted', 'count') ?? 0,
  'soak: not sent in time': value('dropped_iterations', 'count') ?? 0,
  'soak: failed': value('failed', 'count') ?? 0,
}));
