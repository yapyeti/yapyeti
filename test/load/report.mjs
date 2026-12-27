// Writes report.md, the one page that says if a branch passes: node test/load/report.mjs <folder with the logs>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { summarize } from './lib/summary.mjs';

const folder = process.argv[2];
const read = (name) => (existsSync(`${folder}/${name}`) ? readFileSync(`${folder}/${name}`, 'utf8').trim() : '');

const report = summarize({
  branch: process.env.BRANCH ?? '',
  commit: read('commit.txt'),
  bench: read('bench.txt'),
  profile: process.env.PROFILE,
  soakMinutes: process.env.SOAK_MINUTES,
  read,
});
writeFileSync(`${folder}/report.md`, report);
console.log(report);
