import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const script = fileURLToPath(new URL('run.mjs', import.meta.url));
let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'load-run-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Nothing listens on that port, so the load stops when it asks the server if it is the bench. */
function run(...args: string[]) {
  const url = 'http://127.0.0.1:9';
  const env = { PATH: process.env.PATH, API_URL: url, BENCH_URL: url, SINK_URL: url, LOAD_SITE: 'server', REPORT_PATH: folder, EXTRA_PATH: join(folder, 'extra') };
  const { status, stderr } = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
  return { status, stderr };
}

it.each([
  { args: [], stays: ['soak-samples.json', 'soak.1.json'] },
  { args: ['--soak', '1'], stays: ['send-1.1.json'] },
])('forgets its own measures of an older run: $args', ({ args, stays }) => {
  mkdirSync(join(folder, 'raw'));
  for (const file of ['send-1.1.json', 'soak-samples.json', 'soak.1.json']) writeFileSync(join(folder, 'raw', file), '{}');
  expect(run(...args)).toMatchObject({ status: 2, stderr: expect.stringContaining('fetch failed') });
  expect(readdirSync(join(folder, 'raw')).sort()).toEqual(stays);
});

it('does not start when a scenario from outside changes a common limit', () => {
  mkdirSync(join(folder, 'extra'));
  const scenario = `export default { name: 'mine', limits: { 'crashes of the server': { limit: 9, unit: '' } }, run() {} };`;
  writeFileSync(join(folder, 'extra', 'mine.mjs'), scenario);
  expect(run()).toMatchObject({ status: 2, stderr: expect.stringContaining('mine cannot change the limit of: crashes of the server') });
});
