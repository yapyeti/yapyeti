/** The check of `runExtra`. Its limit is in limits/common.json. */
export const UNFINISHED = 'more scenarios: did not finish';

/**
 * The limits and the known failures that the scenarios of EXTRA_SCENARIOS add. Nobody reviews them with the branch, so they
 * cannot touch the `shared` limits, the ones of the repository, nor the ones of each other.
 */
export function contributions(shared, scenarios) {
  const added = { limits: {}, known: {} };
  for (const { name, limits = {}, known = {} } of scenarios) {
    const taken = Object.keys(limits).filter((check) => check in shared || check in added.limits);
    if (taken.length) throw new Error(`${name} cannot change the limit of: ${taken.join(', ')}`);
    const foreign = Object.keys(known).filter((check) => !Object.hasOwn(limits, check));
    if (foreign.length) throw new Error(`${name} cannot accept a failure without a limit of its own: ${foreign.join(', ')}`);
    Object.assign(added.limits, limits);
    Object.assign(added.known, known);
  }
  return added;
}

/** For the report: what judges this branch and is not in the repository. */
export function describeExtra(scenarios) {
  if (!scenarios.length) return '';
  const bound = ({ limit, unit, min }) => `${min ? '≥' : '≤'} ${limit}${unit ? ` ${unit}` : ''}`;
  const list = (entries, describe) => entries.map(describe).join('; ') || 'none';
  const lines = scenarios.map(({ name, limits = {}, known = {} }) => {
    const own = list(Object.entries(limits), ([check, rule]) => `${check} ${bound(rule)}`);
    const accepted = list(Object.entries(known), ([check, { id, limit }]) => `${check}, up to ${limit} (${id})`);
    return `- ${name}. Limits: ${own}. Known failures: ${accepted}.`;
  });
  return ['**Added from outside the repository, by EXTRA_SCENARIOS:**', '', ...lines].join('\n');
}

/**
 * Runs a scenario of EXTRA_SCENARIOS. One that breaks lets the next ones run, and is counted: it may have added its
 * measures before breaking, and then nothing else would be red. It cannot add measures to a `shared` check either: a good
 * one would hide a bad one.
 */
export async function runExtra({ name, run }, tools, log, shared = {}) {
  let broke = 0;
  const add = (check, value) => {
    if (check in shared) throw new Error(`it cannot measure: ${check}`);
    tools.add(check, value);
  };
  try {
    await run({ ...tools, add });
  } catch (error) {
    broke = 1;
    log(`${name} did not finish: ${error?.stack ?? error}\n${error?.cause?.stack ?? ''}`);
  }
  tools.add(UNFINISHED, broke);
}
