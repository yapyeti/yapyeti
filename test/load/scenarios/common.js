import exec from 'k6/execution';
import http from 'k6/http';

import { assertBenchTarget, assertSameServer } from '../lib/target.mjs';

const API = assertBenchTarget(__ENV.API_URL);
const BENCH = assertBenchTarget(__ENV.BENCH_URL);
export const SINK = assertBenchTarget(__ENV.SINK_URL);
assertSameServer(API, BENCH);

/** What run.mjs prepared: `{ instances: [{ name, id, token }], tenants, seeded }`. */
export const plan = JSON.parse(open(__ENV.PLAN));
export const GLOBAL_KEY = __ENV.LOAD_API_KEY;
export const DURATION = __ENV.DURATION;
export const summaryTrendStats = ['med', 'p(95)', 'p(99)', 'max', 'count'];

/** An allowed name could still be a real server on this machine: only one that says it is the bench gets the load. */
export function onlyTheBench() {
  const answer = http.get(`${BENCH}/bench`, { responseType: 'text' });
  if (answer.status !== 200 || answer.json('bench') !== true || `${answer.json('port')}` !== API.split(':')[2]) exec.test.abort('This server is not the bench');
  return answer.json();
}

/** Redirects are never followed: they could leave the bench. */
export function post(path, key, body, params = {}) {
  return http.post(`${API}/${path}`, typeof body === 'string' ? body : JSON.stringify(body ?? {}), {
    timeout: '30s',
    redirects: 0,
    ...params,
    headers: { 'content-type': 'application/json', ...(key && { apikey: key }), ...params.headers },
    tags: { name: path.split('/').slice(0, 2).join('/'), ...params.tags },
  });
}
export const get = (path, key) => http.get(`${API}/${path}`, { redirects: 0, headers: key ? { apikey: key } : {} });

/** What run.mjs keeps of a send that failed: a count of failures does not say if the API refused them or never answered. */
export function sendText({ name, token }, note) {
  // The scenarios that discard the bodies need this one.
  const answer = post(`message/sendText/${name}`, token, text(note), { responseType: 'text' });
  const { status, error, error_code: code, timings } = answer;
  if (status !== 201) {
    const body = String(answer.body ?? '').slice(0, 300);
    console.error(JSON.stringify({ failedSend: { at: new Date().toISOString(), instance: name, status, error, code, ms: Math.round(timings.duration), body } }));
  }
  return answer;
}

/** The control server of the simulated calls. */
export const engine = (path, body) =>
  body === undefined
    ? http.get(`${BENCH}/voip/${path}`)
    : http.post(`${BENCH}/voip/${path}`, JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

/**
 * Invented numbers of the range kept for fiction, and the time of the send for the webhooks to measure their delay.
 * They end in 1 because the simulated WhatsApp has no account for the ones that end in 404.
 */
export const text = (note = '') => ({
  number: `1555010${String(Math.floor(Math.random() * 1_000)).padStart(3, '0')}1`,
  text: `t=${Date.now()} ${note}`,
});

/** Writes the measures for run.mjs: `{ [check]: number }`. One that is missing goes as null, which is red. */
export const measures = (pick) => (data) => {
  const value = (metric, stat) => data.metrics[metric]?.values[stat];
  return { [__ENV.OUT]: JSON.stringify(pick(value), (_check, one) => one ?? null) };
};
