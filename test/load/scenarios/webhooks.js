// Five instances with a healthy webhook, next to five whose webhook takes 5 seconds and five whose webhook never answers.
import { sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Gauge, Trend } from 'k6/metrics';

import { DURATION, measures, onlyTheBench, plan, sendText, SINK, summaryTrendStats } from './common.js';

const healthy = plan.instances.slice(0, 5);
const troubled = plan.instances.slice(5, 15);
const alongside = new Trend('alongside', true);
const ownTrouble = new Trend('own_trouble', true);
const failed = new Counter('failed');
const sentHealthy = new Counter('sent_healthy');
const delay = new Gauge('delay');
const lost = new Gauge('lost');
const misplaced = new Gauge('misplaced');
const unused = new Gauge('unused');

const sender = (run) => ({
  executor: 'constant-arrival-rate',
  exec: run,
  rate: 10,
  duration: DURATION,
  preAllocatedVUs: 30,
  maxVUs: 100,
});
export const options = {
  summaryTrendStats,
  discardResponseBodies: true,
  scenarios: { healthy: sender('fromHealthy'), troubled: sender('fromTroubled') },
};

export function setup() {
  onlyTheBench();
  http.post(`${SINK}/reset`);
}

function send(instances, metric) {
  const answer = sendText(instances[exec.scenario.iterationInTest % instances.length]);
  metric.add(answer.timings.duration);
  if (answer.status !== 201) failed.add(1);
  else if (instances === healthy) sentHealthy.add(1);
}
export const fromHealthy = () => send(healthy, alongside);
export const fromTroubled = () => send(troubled, ownTrouble);

export function teardown() {
  // The last ones are still on their way.
  sleep(3);
  const seen = http.get(`${SINK}/stats`, { responseType: 'text' }).json();
  delay.add(seen.ok.p95 ?? 1e9);
  lost.add(seen.ok.count);
  misplaced.add(seen.misplaced);
  // Without the slow and the dead ones, the healthy ones would have nothing next to them.
  unused.add([seen.slow, seen.dead].filter(({ count }) => !count).length);
  // Otherwise the pending ones would still be retried in the next scenarios.
  http.post(`${SINK}/release`);
}

export const handleSummary = measures((value) => ({
  'webhooks, healthy next to dead ones: send p95': value('alongside', 'p(95)'),
  'webhooks, healthy next to dead ones: delivery p95': value('delay', 'value'),
  'webhooks, healthy next to dead ones: lost': Math.max(0, (value('sent_healthy', 'count') ?? 0) - (value('lost', 'value') ?? 0)),
  'webhooks, own webhook slow or dead: send p95': value('own_trouble', 'p(95)'),
  'webhooks: slow or dead ones that got nothing': value('unused', 'value'),
  'webhooks: failed': value('failed', 'count') ?? 0,
  'webhooks: events in the wrong address': value('misplaced', 'value'),
}));
