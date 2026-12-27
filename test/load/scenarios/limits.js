// Wrong keys and very large bodies, with and without a key, while somebody else keeps working.
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';

import { DURATION, get, measures, onlyTheBench, plan, post, sendText, summaryTrendStats, text } from './common.js';

const [bystander, target] = plan.instances;
const refusal = new Trend('refusal', true);
const working = new Trend('working', true);
const letIn = new Counter('let_in');
const accepted = new Counter('accepted');
const refused = new Counter('refused');
const refusedTooLarge = new Counter('refused_too_large');
const failed = new Counter('failed');
const MB = 1024 * 1024;

export const options = {
  summaryTrendStats,
  scenarios: {
    working: { executor: 'constant-arrival-rate', exec: 'work', rate: 5, duration: DURATION, preAllocatedVUs: 10, maxVUs: 50 },
    wrongKeys: { executor: 'constant-arrival-rate', exec: 'wrongKeys', rate: 50, duration: DURATION, preAllocatedVUs: 20, maxVUs: 100 },
    largeBodies: { executor: 'constant-vus', exec: 'largeBodies', vus: 2, duration: DURATION },
    tooLarge: { executor: 'per-vu-iterations', exec: 'tooLarge', vus: 1, iterations: 1 },
  },
};

export const setup = () => void onlyTheBench();

export function work() {
  const answer = sendText(bystander);
  working.add(answer.timings.duration);
  if (answer.status !== 201) failed.add(1);
}

const keys = [undefined, 'x', 'x'.repeat(4_000), bystander.token.toLowerCase(), `${target.token} `.repeat(2)];
export function wrongKeys() {
  const key = keys[exec.scenario.iterationInTest % keys.length];
  const answer = exec.scenario.iterationInTest % 2
    ? post(`message/sendText/${target.name}`, key, text())
    : get('instance/fetchInstances', key);
  refusal.add(answer.timings.duration);
  if (answer.status !== 401) letIn.add(1);
}

// Valid JSON, so only its size or its wrong key can stop it.
let large;
export function largeBodies() {
  // Here and not outside, where every client of k6 would make its own.
  large ??= `{"number":"15550100000","text":"${'x'.repeat(48 * MB)}"}`;
  const answer = post(`message/sendText/${target.name}`, 'x', large);
  if (answer.status === 401 || answer.status === 413) refused.add(1);
  else accepted.add(1);
}

// More than what a customer can send, with the right key.
export function tooLarge() {
  const answer = post(`message/sendText/${target.name}`, target.token, `{"number":"15550100000","text":"${'x'.repeat(140 * MB)}"}`);
  if (answer.status === 413) refusedTooLarge.add(1);
}

export const handleSummary = measures((value) => ({
  'wrong keys: refusal p95': value('refusal', 'p(95)'),
  'wrong keys: let in': value('let_in', 'count') ?? 0,
  'large bodies: another customer sends, p95': value('working', 'p(95)'),
  'large bodies: another customer fails': value('failed', 'count') ?? 0,
  // Without a single refusal, k6 could not even make those bodies: nothing was tested.
  'large bodies with a key: not refused': 1 - (value('refused_too_large', 'count') ?? 0),
  'large bodies without a key: not refused': value('refused', 'count') ? value('accepted', 'count') ?? 0 : 1,
}));
