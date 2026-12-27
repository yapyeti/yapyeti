import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';

import { memoryMbOf } from '../support/memory-of.mjs';

it('says what another process takes', async () => {
  // It uses them all the time: a system without room would take away what is only kept.
  const code = 'const kept = Buffer.alloc(200 * 1024 * 1024); setInterval(() => console.log(kept.fill(1).length), 20)';
  const child = spawn(process.execPath, ['-e', code]);
  try {
    await once(child.stdout, 'data');
    const taken = memoryMbOf(child.pid);
    expect(taken).toBeGreaterThan(200);
    expect(taken).toBeLessThan(400);
  } finally {
    child.kill();
  }
});
