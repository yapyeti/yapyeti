/** Splits the answer of `npm audit --json` into new and known advisories. */
export function reviewAdvisories({ vulnerabilities }, known) {
  const found = new Map();
  for (const { via } of Object.values(vulnerabilities)) {
    // A text is the name of another package of the list, which carries the advisory.
    for (const advisory of via) {
      if (typeof advisory === 'string') continue;
      const id = advisory.url.split('/').at(-1);
      found.set(id, { id, name: advisory.name, severity: advisory.severity, title: advisory.title });
    }
  }
  const all = [...found.values()];
  const serious = all.filter(({ severity }) => severity === 'high' || severity === 'critical');
  return {
    fresh: serious.filter(({ id }) => !(id in known)),
    accepted: serious.filter(({ id }) => id in known),
    gone: Object.keys(known).filter((id) => !found.has(id)),
    minor: all.length - serious.length,
  };
}
