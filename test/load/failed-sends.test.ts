import { expect, it } from 'vitest';

import { describeFailedSends, failedSends } from './lib/failed-sends.mjs';

const line = (failedSend: object) => JSON.stringify({ failedSend });
const timeout = { instance: 'load-01', status: 0, error: 'request timeout', code: 1050, ms: 30_000, body: '' };
const refused = { instance: 'load-02', status: 500, error: '', code: 1500, ms: 12, body: '{"error":"Internal Server Error"}' };

it('keeps what each failed send got, among whatever else k6 writes', () => {
  const output = ['Request Failed', line(timeout), line(refused), 'thresholds', line(timeout).slice(0, 40)].join('\n');
  expect(failedSends(output)).toEqual([timeout, refused]);
  expect(failedSends('')).toEqual([]);
});

it('counts them by what they got, and tells no answer from a refusal', () => {
  expect(describeFailedSends([refused, timeout, timeout])).toBe(
    '2 × no answer (request timeout) · 1 × 500 {"error":"Internal Server Error"}',
  );
});

it('does not fill the log when every answer is different', () => {
  const failed = Array.from({ length: 9 }, (_, index) => ({ ...refused, body: `${index}` }));
  expect(describeFailedSends(failed)).toMatch(/ · and 4 more kinds$/);
});
