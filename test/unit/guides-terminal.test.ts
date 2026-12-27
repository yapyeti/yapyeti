import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openTerminal } from '../guides/run.mjs';
import { missingIn } from '../guides/steps.mjs';

describe('the terminal where the guides are followed', () => {
  let scratch: string;
  let terminal: ReturnType<typeof openTerminal>;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'yapyeti-terminal-'));
    terminal = openTerminal({ shell: 'sh', cwd: scratch, env: { PATH: process.env.PATH }, scratch });
  });
  afterAll(async () => {
    await terminal.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  // `curl` gives the first 4096 bytes of an answer, then its last line of progress, and then the rest.
  const answerInTwoParts = `
    printf '{"status": "PENDING", "caption": "caf\\303'
    sleep 0.2
    printf '\\r100   4742 100   4742\\n' >&2
    sleep 0.2
    printf '\\251"}'`;
  const shows = (code: string) => ({ answers: [{ language: 'json', code }] });

  it('reads whole an answer with the progress of curl in the middle', async () => {
    const { output, status } = await terminal.run(answerInTwoParts, 10_000);
    expect(status).toBe(0);
    expect(missingIn(shows('{"status": "PENDING", "caption": "café"}'), output)).toEqual([]);
    expect(output).toContain('100   4742 100   4742');
  });

  it('still says that an answer is not the one of the guide', async () => {
    const { output } = await terminal.run(answerInTwoParts, 10_000);
    expect(missingIn(shows('{"status": "READ"}'), output)).toEqual(['{"status": "READ"}']);
  });

  it('gives what a command says of its errors, its status, and nothing of the command before', async () => {
    const { output, status } = await terminal.run(`echo 'it did not start' >&2; (exit 3)`, 10_000);
    expect(status).toBe(3);
    expect(output.trim()).toBe('it did not start');
  });
});
