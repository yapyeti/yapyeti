import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** What a process takes, in MB. In Linux the system itself says it: the `ps` of Alpine does not take `-p`. */
export function memoryMbOf(pid) {
  const kb =
    process.platform === 'linux'
      ? /^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]
      : execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString();
  // What cannot be read is not 0, which would be under any limit.
  if (!(Number(kb) > 0)) throw new Error(`The memory of the process ${pid} cannot be read`);
  return Number(kb) / 1_024;
}
