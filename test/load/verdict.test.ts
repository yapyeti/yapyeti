import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { reviewAdvisories } from './lib/advisories.mjs';
import { summarize } from './lib/summary.mjs';
import { reviewTests } from './lib/tests.mjs';
import { describeMachine, floors, growthPerHour, isRed, judge, limitsOf, table, withoutLimit } from './lib/verdict.mjs';

const HOUR = 3_600_000;

describe('the verdict of the load', () => {
  const limits = {
    'send: p95': { limit: 100, unit: 'ms' },
    'send: longest pause': { limit: 100, unit: 'ms', worst: true },
    'send: failed': { limit: 0, unit: '' },
  };
  const good = { 'send: p95': [70, 70, 70], 'send: longest pause': [70, 70, 70], 'send: failed': [0, 0, 0] };
  const row = (check: string, values: number[], known = {}) =>
    judge(limits, { ...good, [check]: values }, known).find((one) => one.check === check);

  it('takes the second best round of a time: a bad moment of the machine only spoils one', () => {
    expect(row('send: p95', [80, 900, 70])).toMatchObject({ status: 'passed', value: 80 });
    expect(row('send: p95', [101, 900, 70])).toMatchObject({ status: 'failed', value: 101 });
    // A server that gets slower with every round.
    expect(row('send: p95', [70, 200, 400])).toMatchObject({ status: 'failed', value: 200 });
  });

  it('judges a time with the quiet rounds, and a failure with all of them', () => {
    const rounds = { ...good, 'send: p95': [70, 300, 300], 'send: failed': [0, 1, 0] };
    const verdict = (calm: object) => judge(limits, rounds, {}, calm).map(({ status }) => status);
    expect(verdict({ 'send: p95': [70, 80], 'send: failed': [0, 0] })).toEqual(['passed', 'passed', 'failed']);
    // Slow with the machine quiet, although the other rounds were good.
    const slow = judge(limits, { ...good, 'send: p95': [70, 70, 300, 300] }, {}, { 'send: p95': [300, 300] });
    expect(slow[0]).toMatchObject({ status: 'failed', value: 300 });
    expect(verdict({ 'send: p95': [70] })[0]).toBe('failed');
    const late = { late: { limit: 0, unit: '', timing: true } };
    expect(judge(late, { late: [0, 9, 0] }, {}, { late: [0, 0] })[0].status).toBe('passed');
    expect(judge(late, { late: [0, 9, 0] }, {}, { late: [0, 9] })[0].status).toBe('failed');
  });

  it('takes the worst round of everything else, because once is enough', () => {
    expect(row('send: failed', [0, 1, 0])).toMatchObject({ status: 'failed', value: 1 });
    expect(row('send: longest pause', [70, 70, 900])).toMatchObject({ status: 'failed', value: 900 });
  });

  it('judges a pause of the server twice: the second best round, and the worst one with a limit of its own', () => {
    const folder = new URL('limits/', import.meta.url);
    const rules = readdirSync(folder).flatMap((file) => Object.entries(JSON.parse(readFileSync(new URL(file, folder), 'utf8')).limits));
    const pauses = Object.fromEntries(rules.filter(([check]) => check.includes('longest pause'))) as typeof limits;
    expect(Object.keys(pauses)).toHaveLength(5);
    const verdict = (values: number[], known = {}) =>
      judge(pauses, Object.fromEntries(Object.keys(pauses).map((check) => [check, values])), known);
    const all = (status: string) => Object.keys(pauses).map(() => status);
    expect(verdict([20, 20, 5000]).map(({ status }) => status)).toEqual(all('failed'));
    expect(verdict([20, 20, 1000]).map(({ status }) => status)).toEqual(all('passed'));
    expect(verdict([20, 500, 500]).map(({ status }) => status)).toEqual(all('failed'));
    expect(table(verdict([20, 20, 5000]))).toContain('| 20 ms | ≤ 227 ms, every round ≤ 1000 ms | **RED** the worst round, 5000 |');
    // Neither does an owner excuse it.
    const known = Object.fromEntries(Object.keys(pauses).map((check) => [check, { id: 'BUG-1', limit: 600 }]));
    expect(verdict([20, 500, 500], known).map(({ status }) => status)).toEqual(all('known'));
    expect(verdict([20, 500, 5000], known).map(({ status }) => status)).toEqual(all('failed'));
  });

  it('is red when a check stops being measured, even in one round', () => {
    expect(row('send: failed', [0, NaN, 0])).toMatchObject({ status: 'failed', why: 'no measure' });
    expect(row('send: p95', [])).toMatchObject({ status: 'failed', why: 'no measure' });
    expect(isRed(judge(limits, { ...good, 'send: p95': [] }))).toBe(true);
  });

  it('refuses a limit without a unit, which would not know what round to take', () => {
    expect(() => judge({ 'data of another customer': { limit: 0 } }, {})).toThrow('needs a number and a unit');
  });

  it('shows a known failure with its identifier, and is red when it gets worse', () => {
    const known = { 'send: p95': { id: 'BUG-1', limit: 400 } };
    const rows = judge(limits, { ...good, 'send: p95': [300, 300] }, known);
    expect(isRed(rows)).toBe(false);
    expect(table(rows)).toContain('| send: p95 | 300 · 300 | 300 ms | ≤ 100 ms | known failure (BUG-1) |');
    expect(row('send: p95', [500, 500], known)).toMatchObject({ status: 'failed', why: 'worse than known, 400' });
    expect(table(judge(limits, good, known))).toContain('ok, no longer fails (BUG-1)');
  });

  it('never accepts a load without limits, or a measure that nobody watches', () => {
    const own = { limits: { 'send: p95': { limit: 100, unit: 'ms' } } };
    const common = { limits: { 'send: failed': { limit: 0, unit: '' } } };
    expect(Object.keys(limitsOf(common, own))).toEqual(['send: failed', 'send: p95']);
    expect(() => limitsOf(common, { limits: {} })).toThrow('There are no limits');
    expect(() => limitsOf({}, own)).toThrow('There are no limits');
    expect(() => limitsOf(common, { limits: { ...own.limits, 'send: failed': { limit: 9, unit: '' } } })).toThrow('cannot change');

    const rows = withoutLimit(own.limits, { 'send: p95': [1], 'new: p95': [1] });
    expect(rows).toMatchObject([{ check: 'new: p95', why: 'no limit' }]);
    expect(isRed(rows)).toBe(true);
  });

  it('can ask for at least a value', () => {
    const least = { 'answers checked': { limit: 100, unit: '', min: true } };
    expect(judge(least, { 'answers checked': [99] })[0].status).toBe('failed');
    expect(judge(least, { 'answers checked': [100] })[0].status).toBe('passed');
    expect(judge(least, { 'answers checked': [500, 99, 500] })[0].status).toBe('failed');
  });
});

describe('the growth of a long run', () => {
  it('sees a leak under the ups and downs of the garbage collector', () => {
    const sawtooth = (leak: number) =>
      Array.from({ length: 240 }, (_, n) => [n * 15_000, 100 + (n % 8) * 10 + (leak * n * 15_000) / HOUR]);
    expect(Math.abs(growthPerHour(floors(sawtooth(0), 5 * 60_000)))).toBeLessThan(0.5);
    expect(growthPerHour(floors(sawtooth(50), 5 * 60_000))).toBeCloseTo(50, 0);
  });
});

describe('the advisories of the dependencies', () => {
  const advisory = (id: string, severity: string) => ({ url: `https://github.com/advisories/${id}`, name: 'pkg', severity, title: 't' });
  const audit = { vulnerabilities: { a: { via: [advisory('GHSA-1', 'high'), 'b'] }, b: { via: [advisory('GHSA-2', 'critical'), advisory('GHSA-3', 'low')] } } };

  it('only fails for the serious ones nobody has written down', () => {
    const { fresh, accepted, gone, minor } = reviewAdvisories(audit, { 'GHSA-1': 'BUG-9', 'GHSA-0': 'BUG-1' });
    expect(fresh.map(({ id }) => id)).toEqual(['GHSA-2']);
    expect(accepted.map(({ id }) => id)).toEqual(['GHSA-1']);
    expect(gone).toEqual(['GHSA-0']);
    expect(minor).toBe(1);
  });
});

describe('the report of a branch', () => {
  const steps = ['prepare', 'types', 'lint', 'build', 'unit', 'integration', 'image', 'secrets', 'dependencies', 'load'];
  const all = Object.fromEntries(steps.map((step) => [`${step}.exit`, '0']));
  const report = (files: Record<string, string>, profile = 'short', soakMinutes = '0') =>
    summarize({ branch: 'x', commit: 'abc', bench: '', profile, soakMinutes, read: (name: string) => files[name] ?? '' });

  it('starts with the verdict', () => {
    expect(report(all)).toMatch(/^# GREEN\n/);
    // The log of the load repeats its table: each failure counts once.
    const load = '| a | known failure (BUG-1) |';
    const known = { 'load.md': load, 'load.log': load, 'unit.log': 'known    a.test.ts > waits (BUG-2)' };
    expect(report({ ...all, ...known })).toMatch(/^# GREEN, with 2 known failures\n/);
  });

  it('names the step that failed, not the ones stopped because of it', () => {
    const red = report({ ...all, 'types.exit': '143', 'lint.exit': '1', 'lint.log': 'unused variable' });
    expect(red).toMatch(/^# RED: Lint\n/);
    expect(red).toContain('| Types | stopped |');
    expect(red).toContain('unused variable');
  });

  it('does not take for stopped a step that ran out of memory', () => {
    expect(report({ ...all, 'build.exit': '134', 'build.log': 'heap out of memory' })).toMatch(/^# RED: Build\n/);
  });

  it('is not green when a step did not run', () => {
    expect(report({ ...all, 'secrets.exit': '' })).toMatch(/^# RED: the run did not finish\n/);
    expect(report({ ...all, 'load.exit': '' })).toMatch(/^# RED: the run did not finish\n/);
    expect(report({ ...all, 'load.exit': '' }, 'none')).toMatch(/^# GREEN, without load\n/);
    expect(report({ ...all, 'load.md': 'Only a part of the load was run' })).toMatch(/^# GREEN, with only a part of the load\n/);
    expect(report(all, 'long', '60')).toMatch(/^# RED: the run did not finish\n/);
    expect(report({ ...all, 'soak.exit': '1', 'soak.md': '| memory | **RED** |' }, 'long', '60')).toMatch(/^# RED: Soak\n[^]*## Soak\n\n\| memory/);
  });

  it('counts a soak by hand, although nobody said its minutes', () => {
    const byHand = (files: Record<string, string>) =>
      summarize({ branch: '', commit: '', bench: '', profile: undefined, soakMinutes: undefined, read: (name: string) => files[name] ?? '' });
    expect(byHand(all)).toMatch(/^# GREEN\n/);
    expect(byHand({ ...all, 'soak.exit': '1', 'soak.log': 'x' })).toMatch(/^# RED: Soak\n/);
    expect(byHand({ ...all, 'soak.log': 'cut in the middle' })).toMatch(/^# RED: the run did not finish\n/);
    expect(byHand({ ...all, 'soak.exit': '0', 'soak.log': 'x' })).toMatch(/^# GREEN\n[^]*\| Soak \| ok \|/);
  });

  it('says that the branch changes what the gate accepts', () => {
    expect(report(all)).not.toContain('review it');
    expect(report({ ...all, 'changed.txt': 'test/load/limits/server.json' })).toContain('review it:** test/load/limits/server.json');
  });
});

describe('the tests that already fail', () => {
  const known = { 'test/a.test.ts > waits': { id: 'BUG-2', message: 'timed out' } };

  it('accepts a known failure only for its own reason', () => {
    const late = { test: 'test/a.test.ts > waits', messages: ['Test timed out in 5000ms'] };
    const wrong = { test: 'test/a.test.ts > waits', messages: ['expected 1 to be 2'] };
    const both = { test: 'test/a.test.ts > waits', messages: ['Test timed out in 5000ms', 'x is not a function'] };
    const other = { test: 'test/b.test.ts', messages: ['Test timed out in 5000ms'] };
    expect(reviewTests([late, wrong, both, other], known)).toEqual({ fresh: [wrong, both, other], accepted: [late] });
  });

  it.each(['', ' ', undefined])('refuses a known failure with the message %j, which any error has', (message) => {
    const failure = { test: 'test/a.test.ts > waits', messages: ['anything'] };
    expect(() => reviewTests([failure], { [failure.test]: { id: 'BUG-2', message } })).toThrow('needs its message');
  });
});

it('says when the machine was busier than when the limits were set', () => {
  const reference = { fixedWorkMs: 200, waitedPercent: 5 };
  const quiet = { fixedWorkMs: 210, waitedPercent: 6 };
  const busy = { fixedWorkMs: 600, waitedPercent: 40 };
  expect(describeMachine([quiet, busy, quiet], reference)).not.toContain('repeat the run');
  expect(describeMachine([quiet, busy, busy], reference)).toContain('repeat the run');
  expect(describeMachine([quiet], reference)).not.toContain('repeat the run');
  expect(describeMachine([{ fixedWorkMs: 300, waitedPercent: 6 }], reference)).toContain('repeat the run');
  expect(describeMachine([{ fixedWorkMs: 200, waitedPercent: 30 }], reference)).toContain('repeat the run');
});
