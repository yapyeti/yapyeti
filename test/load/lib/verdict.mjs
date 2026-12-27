// Turns the measures of the rounds into a verdict. Pure functions: see test/load/verdict.test.ts.

/**
 * What counts of the rounds. Of a time, the second best: one bad moment of the machine spoils one round, while a server
 * that is slower, or slower each time, is so in the others. Of everything else, the worst: one answer with the data of
 * another customer is enough.
 */
export function counts(values, { unit, min = false, worst = false }) {
  const sorted = [...values].sort((one, other) => one - other);
  if (unit === 'ms' && !worst) return sorted[Math.min(1, sorted.length - 1)];
  return min ? sorted[0] : sorted.at(-1);
}

/** Growth per hour of a series of `[milliseconds, value]`, by least squares. */
export function growthPerHour(points) {
  if (points.length < 2) return 0;
  const meanX = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const meanY = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  const covariance = points.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0);
  const variance = points.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0);
  return variance ? (covariance / variance) * 3_600_000 : 0;
}

/** The lowest value of each window: what stays after the garbage collector has passed. */
export function floors(points, windowMs) {
  const lowest = new Map();
  for (const [x, y] of points) {
    const window = Math.floor((x - points[0][0]) / windowMs);
    if (!lowest.has(window) || y < lowest.get(window)[1]) lowest.set(window, [x, y]);
  }
  return [...lowest.values()];
}

/**
 * Compares every limit with its rounds.
 *
 * `limits`: `{ [check]: { limit, unit, min?, worst?, worstLimit?, timing? } }`. With `min`, lower is worse. With `worst`, a
 * time also takes its worst round. With `worstLimit`, it takes the second best for `limit`, and no round can go beyond the
 * other one: that is a failure even if the check is a known one.
 * `rounds`: `{ [check]: number[] }`.
 * `known`: `{ [check]: { id, limit } }`, failures that already have an owner: they are shown, and do not turn the run red
 * while they stay within their own limit.
 *
 * `calm`: like `rounds`, only with the ones of a quiet machine. The times, and what has `timing`, are judged with
 * them when there are two or more. A failure counts wherever it happened.
 *
 * A limit without a measure, even in one round, is a failure: a scenario that stops measuring must not look healthy.
 */
export function judge(limits, rounds, known = {}, calm = {}) {
  return Object.entries(limits).map(([check, rule]) => {
    const { limit, unit, min = false, worstLimit = min ? -Infinity : Infinity } = rule;
    if (unit === undefined || !Number.isFinite(limit) || typeof worstLimit !== 'number') throw new Error(`The limit of "${check}" needs a number and a unit`);
    const values = rounds[check] ?? [];
    const owner = known[check];
    const row = { check, unit, limit, min, worstLimit: rule.worstLimit, values, known: owner?.id };
    if (!values.length || !values.every(Number.isFinite)) return { ...row, status: 'failed', why: 'no measure' };
    const quiet = calm[check] ?? [];
    const dependsOnTheMachine = unit === 'ms' || rule.timing;
    const judged = dependsOnTheMachine && quiet.length > 1 ? quiet : values;
    const value = counts(judged, rule);
    const isWithin = (bound, one = value) => (min ? one >= bound : one <= bound);
    const worst = counts(judged, { ...rule, worst: true });
    if (!isWithin(worstLimit, worst)) return { ...row, value, status: 'failed', why: `the worst round, ${round(worst)}` };
    if (isWithin(limit)) return { ...row, value, status: owner ? 'fixed' : 'passed' };
    if (owner && isWithin(owner.limit)) return { ...row, value, status: 'known' };
    return { ...row, value, status: 'failed', why: owner && `worse than known, ${owner.limit}` };
  });
}

/**
 * The limits of a site: the ones that are the same everywhere, such as no answer with data of another customer, and the
 * ones that depend on the machine. Neither can be empty, and a site cannot loosen what is the same everywhere.
 */
export function limitsOf(common, site) {
  for (const { limits } of [common, site]) {
    if (!Object.keys(limits ?? {}).length) throw new Error('There are no limits: the load would accept anything');
  }
  const repeated = Object.keys(site.limits).filter((check) => check in common.limits);
  if (repeated.length) throw new Error(`The site cannot change the common limit of: ${repeated.join(', ')}`);
  return { ...common.limits, ...site.limits };
}

/** What was measured and nobody watches is a failure too: a new scenario without limits must not look healthy. */
export const withoutLimit = (limits, rounds) =>
  Object.keys(rounds)
    .filter((check) => !(check in limits))
    .map((check) => ({ check, values: rounds[check], status: 'failed', why: 'no limit' }));

export const isRed = (rows) => rows.some(({ status }) => status === 'failed');

export const round = (value) => (Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10);

const LABELS = {
  passed: 'ok',
  failed: '**RED**',
  known: 'known failure',
  fixed: 'ok, no longer fails',
  skipped: 'not applicable',
};

/** The table of the report, in Markdown. */
export function table(rows) {
  const lines = ['| Check | Rounds | What counts | Limit | Result |', '|---|---|---|---|---|'];
  for (const { check, values = [], value, limit, worstLimit, unit, min, status, known, why } of rows) {
    const measured = value === undefined ? '-' : `${round(value)} ${unit}`;
    const sign = min ? '≥' : '≤';
    const every = worstLimit === undefined ? '' : `, every round ${sign} ${worstLimit} ${unit}`;
    const bound = limit === undefined ? '-' : `${sign} ${limit} ${unit}${every}`;
    const result = [LABELS[status], known && `(${known})`, why].filter(Boolean).join(' ');
    lines.push(`| ${check} | ${values.map((one) => (Number.isFinite(one) ? round(one) : '?')).join(' · ') || '-'} | ${measured} | ${bound} | ${result} |`);
  }
  return lines.join('\n');
}

/** Whether something else was using the machine, compared with the day the limits were set. */
export const isBusy = ({ fixedWorkMs, waitedPercent }, reference) =>
  !!reference && (fixedWorkMs > reference.fixedWorkMs * 1.3 || waitedPercent > reference.waitedPercent + 10);

/** It never changes the verdict: it says whether a red one deserves a second run. */
export function describeMachine(machines, reference) {
  const list = (field) => machines.map((machine) => machine[field] ?? '?').join(' · ');
  const text =
    `Machine, in each round: the same fixed work took ${list('fixedWorkMs')} ms ` +
    `and the bench waited for a processor ${list('waitedPercent')} % of the time`;
  if (!reference) return `${text}.`;
  const quiet = machines.filter((machine) => !isBusy(machine, reference)).length;
  const before = `when the limits were set, ${reference.fixedWorkMs} ms and ${reference.waitedPercent} %`;
  return `${text}; ${before}.${quiet < Math.min(2, machines.length) ? ' **It was busier than then: repeat the run before believing a red.**' : ''}`;
}
