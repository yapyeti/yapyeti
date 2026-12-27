import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { contributions, describeExtra, runExtra, UNFINISHED } from './lib/extra.mjs';
import { isRed, judge } from './lib/verdict.mjs';

const common = JSON.parse(readFileSync(new URL('limits/common.json', import.meta.url), 'utf8')).limits;

async function verdictOf(run: (tools: any) => Promise<void>) {
  const rounds: Record<string, number[]> = {};
  const add = (check: string, value: number) => void (rounds[check] ??= []).push(value);
  await runExtra({ name: 'mine', run }, { add }, () => undefined, common);
  const limits = { mine: { limit: 1, unit: '' }, [UNFINISHED]: common[UNFINISHED] };
  return isRed(judge(limits, rounds));
}

it('a scenario that breaks after its measures is red', async () => {
  const add = async ({ add }: any) => add('mine', 0);
  expect(await verdictOf(add)).toBe(false);
  expect(await verdictOf(async (tools) => (await add(tools), Promise.reject(new Error('late'))))).toBe(true);
});

const [taken] = Object.keys(common);
const own = { mine: { limit: 1, unit: 'ms' } };

it('a scenario from outside only adds limits and known failures of its own', () => {
  const known = { mine: { id: 'BUG-1', limit: 9 } };
  expect(contributions(common, [{ name: 'a', limits: own, known }, { name: 'b' }])).toEqual({ limits: own, known });
  const looser = { name: 'a', limits: { [taken]: { limit: 99, unit: '' } } };
  expect(() => contributions(common, [looser])).toThrow(`a cannot change the limit of: ${taken}`);
  expect(() => contributions(common, [{ name: 'a', limits: own }, { name: 'b', limits: own }])).toThrow('b cannot change the limit of: mine');
  const excuse = { name: 'a', limits: own, known: { [taken]: { id: 'BUG-1', limit: 99 } } };
  expect(() => contributions(common, [excuse])).toThrow(`a cannot accept a failure without a limit of its own: ${taken}`);
});

it('a scenario from outside cannot hide a bad measure of the repository behind a good one', async () => {
  expect(await verdictOf(async ({ add }) => (add('mine', 0), add(taken, 0)))).toBe(true);
});

it('the report lists what comes from outside', () => {
  const scenario = { name: 'extra-1', limits: { ...own, least: { limit: 5, unit: '', min: true } }, known: { mine: { id: 'BUG-1', limit: 9 } } };
  const text = describeExtra([scenario]);
  expect(text).toContain('- extra-1. Limits: mine ≤ 1 ms; least ≥ 5. Known failures: mine, up to 9 (BUG-1).');
  expect(describeExtra([{ name: 'b' }])).toContain('- b. Limits: none. Known failures: none.');
  expect(describeExtra([])).toBe('');
});
