// Calls at the same time up to the limit, and one more. Only on branches with simulated calls.
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

import { engine, get, GLOBAL_KEY, measures, onlyTheBench, plan, post, summaryTrendStats } from './common.js';

const PER_INSTANCE = 5;
const NUMBER = '15550100000';
const [first, second, third] = plan.instances;
const placing = new Trend('placing', true);
const beyond = new Counter('beyond');
const missing = new Counter('missing');
const stuck = new Counter('stuck');
const finished = new Counter('finished');
const ITERATIONS = 5;

export const options = { summaryTrendStats, scenarios: { calls: { executor: 'shared-iterations', vus: 1, iterations: ITERATIONS, maxDuration: '2m' } } };

export function setup() {
  onlyTheBench();
  const limits = { allowedDestinations: [NUMBER], maxConcurrentCalls: PER_INSTANCE, maxCallsPerDay: 10_000 };
  for (const { name } of [first, second, third]) {
    const answer = post(`voip/settings/${name}`, GLOBAL_KEY, { limits });
    if (answer.status !== 200) throw new Error(`Could not set the limits: ${answer.status} ${answer.body}`);
  }
}

const request = ({ name, token }) => ({
  method: 'POST',
  url: `${__ENV.API_URL}/voip/place/${name}`,
  body: JSON.stringify({ number: NUMBER }),
  params: { redirects: 0, headers: { apikey: token, 'content-type': 'application/json' } },
});
const place = (...instances) => http.batch(instances.map(request));
const refused = ({ status, body }, limit) => status === 429 && body.includes(limit);
const live = () => engine('calls').json().filter(({ status }) => status !== 'ended');

export default function upToTheLimit() {
  // The two instances ask for one call more than they can have, all at once. Together they fill the server.
  const all = place(...Array(PER_INSTANCE + 1).fill(first), ...Array(PER_INSTANCE + 1).fill(second));
  all.forEach(({ timings }) => placing.add(timings.duration));
  for (const answers of [all.slice(0, PER_INSTANCE + 1), all.slice(PER_INSTANCE + 1)]) {
    const placed = answers.filter(({ status }) => status === 201).length;
    if (placed > PER_INSTANCE || !answers.some((answer) => refused(answer, 'maxConcurrentCalls'))) beyond.add(1);
    if (placed < PER_INSTANCE) missing.add(1);
  }
  const [overflow] = place(third);
  if (!refused(overflow, 'maxTotalCalls')) beyond.add(1);

  // A place that is given back can be used again.
  engine('hangup', { id: live()[0].id });
  const [again] = place(third);
  if (again.status !== 201) stuck.add(1);

  for (const { id } of live()) engine('hangup', { id });
  if (live().length) stuck.add(1);
  finished.add(1);
}

export const handleSummary = measures((value) => ({
  'calls: beyond the limit': value('beyond', 'count') ?? 0,
  'calls: refused below the limit': value('missing', 'count') ?? 0,
  'calls: places not given back': value('stuck', 'count') ?? 0,
  // k6 goes on after an exception as if nothing had happened.
  'calls: rounds that broke': ITERATIONS - (value('finished', 'count') ?? 0),
  'calls: place p95': value('placing', 'p(95)'),
}));
