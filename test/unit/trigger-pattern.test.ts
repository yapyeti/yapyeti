import { randomUUID } from 'node:crypto';
import { Script } from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { findBotByTrigger } from '@utils/findBotByTrigger';
import { testPattern } from '@utils/testPattern';

import { table } from '../support/bots';

const never = `${'a'.repeat(60)}!`;
const regex = (id: string, triggerValue: string) => ({
  id,
  enabled: true,
  instanceId: 'one',
  triggerType: 'keyword',
  triggerOperator: 'regex',
  triggerValue,
});

afterEach(() => void vi.restoreAllMocks());

/** The machine stops for 400 ms in each one of the next tries, and the limit of time ends them. */
const stopMachine = (tries: number) => {
  const run = vi.spyOn(Script.prototype, 'runInContext');
  for (let i = 0; i < tries; i++)
    run.mockImplementationOnce(() => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
      throw Object.assign(new Error('timed out'), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
    });
  return run;
};

describe('the regular expression of a trigger', () => {
  it('matches as it always did', () => {
    const id = randomUUID();
    expect(testPattern('^(hola|buenas)\\b', 'hola, ¿qué tal?', id)).toBe(true);
    expect(testPattern('(?<=a)b(?!c)', 'abd', id)).toBe(true);
    expect(testPattern('(\\w)\\1', 'abc', id)).toBe(false);
  });

  it('does not keep the server for longer than its share, however many there are', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const id = randomUUID();
    const start = performance.now();
    for (let i = 0; i < 200; i++) expect(testPattern(`(a+)+$|${i}`, never, id)).toBe(false);
    expect(performance.now() - start).toBeLessThan(1500);
    // The ones of the others still work.
    expect(testPattern('^hola', 'hola', randomUUID())).toBe(true);
  });

  it('one that is slow does not use up the time of the good ones of its instance', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const id = randomUUID();
    for (let i = 0; i < 10; i++) {
      expect(testPattern('(a+)+$', never, id)).toBe(false);
      expect(testPattern('^a', never, id)).toBe(true);
    }
  });

  it('one that is good still matches when the machine stops while it is tested', () => {
    const id = randomUUID();
    stopMachine(1);
    expect(testPattern('^hola', 'hola', id)).toBe(true);
    expect(testPattern('^hola', 'hola', id)).toBe(true);
  });

  it('a machine that stops twice leaves out that expression only', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const id = randomUUID();
    const run = stopMachine(2);
    expect(testPattern('^hola', 'hola', id)).toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
    expect(testPattern('^buenas', 'buenas', id)).toBe(true);
  });

  it('the long messages of a contact do not stop it for the others', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const id = randomUUID();
    const long = 'pedido '.repeat(15_000);
    for (let i = 0; i < 10; i++) expect(testPattern(`pedido.*cancelar${i}`, long, id)).toBe(false);
    expect(testPattern('pedido.*cancelar0', 'pedido cancelar0', id)).toBe(true);
    expect(testPattern('^hola', 'hola', id)).toBe(true);
  });

  it('one too long to be read in time is not read', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const groups = Array.from({ length: 30_000 }, (_, n) => `(?<g${n}>a)`).join('|');
    const start = performance.now();
    expect(testPattern(groups, 'a', randomUUID())).toBe(false);
    expect(performance.now() - start).toBeLessThan(100);
  });

  it('one that is slow or cannot be read does not stop the next bot', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const bots = table([regex('slow', '(a+)+$'), regex('broken', '(price'), regex('good', '!$')]);
    expect(await findBotByTrigger(bots, never, 'one')).toMatchObject({ id: 'good' });
  });
});

describe('the bot with the most concrete trigger', () => {
  const all = { ...regex('all', ''), triggerType: 'all', triggerOperator: null, triggerValue: null };
  const word = (triggerOperator: string, triggerValue: string) => ({
    ...regex(triggerOperator, triggerValue),
    triggerOperator,
  });

  it.each([
    word('equals', 'prices please'),
    word('regex', '^prices'),
    word('startsWith', 'prices'),
    word('endsWith', 'please'),
    word('contains', 'ices'),
    { ...regex('advanced', 'contains:prices'), triggerType: 'advanced', triggerOperator: null },
  ])('answers before the one that takes everything: $id', async (bot) => {
    const bots = table([all, bot]);
    expect(await findBotByTrigger(bots, 'prices please', 'one')).toMatchObject({ id: bot.id });
    // Without a match, or without a text, it is for the one that takes everything.
    expect(await findBotByTrigger(bots, 'hello', 'one')).toMatchObject({ id: 'all' });
    expect(await findBotByTrigger(bots, '', 'one')).toMatchObject({ id: 'all' });
  });
});
