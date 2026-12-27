import { readdirSync, rmSync } from 'node:fs';

/**
 * Deletes the measures that an older run left in `folder`, or they would be taken for the ones of this. `load` and `soak`
 * share it and go one after the other: each one only forgets its own.
 */
export function forgetOlder(folder, report) {
  for (const file of readdirSync(folder)) {
    if (file.startsWith('soak') === (report === 'soak')) rmSync(`${folder}/${file}`, { recursive: true, force: true });
  }
}
