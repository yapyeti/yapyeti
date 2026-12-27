// Texts from 1, 10 or 50 instances at a fixed pace, whatever the API takes to answer.
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';

import { DURATION, measures, onlyTheBench, plan, sendText, summaryTrendStats } from './common.js';

const instances = plan.instances.slice(0, Number(__ENV.INSTANCES));
const took = new Trend('took', true);
const failed = new Counter('failed');
const accepted = new Counter('accepted');

export const options = {
  summaryTrendStats,
  discardResponseBodies: true,
  scenarios: {
    send: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE),
      duration: DURATION,
      preAllocatedVUs: 50,
      maxVUs: 200,
    },
  },
};

export const setup = () => void onlyTheBench();

export default function send() {
  const answer = sendText(instances[exec.scenario.iterationInTest % instances.length]);
  took.add(answer.timings.duration);
  if (answer.status !== 201) failed.add(1);
  else accepted.add(1);
}

const label = `send, ${instances.length} instance${instances.length > 1 ? 's' : ''}`;
export const handleSummary = measures((value) => ({
  [`${label}: median`]: value('took', 'med'),
  [`${label}: p95`]: value('took', 'p(95)'),
  [`${label}: failed`]: value('failed', 'count') ?? 0,
  // For run.mjs, which compares it with what reached WhatsApp.
  accepted: value('accepted', 'count') ?? 0,
  [`${label}: not sent in time`]: value('dropped_iterations', 'count') ?? 0,
}));
