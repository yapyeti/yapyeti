// `npm test`, minus the failures already written down with their owner in known-failures.json.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { reviewTests } from './lib/tests.mjs';

const output = join(mkdtempSync(join(tmpdir(), 'tests-')), 'failures.json');
const reporter = fileURLToPath(new URL('lib/tests.mjs', import.meta.url));
const { status } = spawnSync('npm', ['test', '--', '--reporter=default', `--reporter=${reporter}`], {
  stdio: 'inherit',
  env: { ...process.env, TEST_FAILURES: output },
});

const { tests: known } = JSON.parse(readFileSync(new URL('known-failures.json', import.meta.url), 'utf8'));
const failures = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : [];
const { fresh, accepted } = reviewTests(failures, known);
for (const { test } of accepted) console.log(`known    ${test} (${known[test].id})`);
const quiet = Object.keys(known).filter((name) => !accepted.some(({ test }) => test === name));
if (quiet.length) console.log(`no longer failing, of the known ones: ${quiet.length}`);
for (const { test } of fresh) console.log(`RED      ${test}`);

// A red that nobody explains stays red.
process.exitCode = status === 0 || (accepted.length && !fresh.length) ? 0 : 1;
