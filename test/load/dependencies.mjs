// Known vulnerabilities in what production installs: `npm audit`, minus the ones already written down with their owner
// in known-failures.json. Only the high and critical ones turn the gate red.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { reviewAdvisories } from './lib/advisories.mjs';

const { stdout, stderr } = spawnSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', maxBuffer: 1 << 28 });
const audit = JSON.parse(stdout || '{}');
if (!audit.vulnerabilities) {
  console.error(`npm audit did not answer: ${audit.message ?? stderr}`);
  process.exit(2);
}
const { dependencies: known } = JSON.parse(readFileSync(new URL('known-failures.json', import.meta.url), 'utf8'));
const { fresh, accepted, gone, minor } = reviewAdvisories(audit, known);

for (const { id, name, severity, title } of accepted) console.log(`known    ${id} ${severity} ${name}: ${title} (${known[id]})`);
for (const id of gone) console.log(`gone     ${id}: it no longer applies, take it out of known-failures.json`);
for (const { id, name, severity, title } of fresh) console.log(`RED      ${id} ${severity} ${name}: ${title}`);
console.log(`high or critical: ${fresh.length} new, ${accepted.length} known; ${minor} lower`);
process.exitCode = fresh.length ? 1 : 0;
