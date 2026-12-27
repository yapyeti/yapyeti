// Follows a guide as a person does: pastes its commands in one terminal, in order, saves its files, changes `.env`, and
// looks at whether what comes is what the guide shows.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { missingIn, stepsOf } from './steps.mjs';

/**
 * A terminal that stays open. `run` gives what the commands write, and the status of the last one. What they answer and
 * what they say meanwhile are read apart: `curl` writes its progress in the middle of a long answer when it is not in a
 * real terminal, and there a person sees the answer whole.
 */
export function openTerminal({ shell, cwd, env, scratch }) {
  // In a group of its own: what a command leaves running ends with the terminal.
  const child = spawn(shell, [], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const written = { stdout: '', stderr: '' };
  for (const name of Object.keys(written)) {
    child[name].setEncoding('utf8').on('data', (text) => (written[name] += text));
  }
  const all = () => `${written.stderr}\n${written.stdout}`;
  const closed = new Promise((resolve) => child.once('close', resolve));
  let count = 0;

  return {
    close: () => (child.stdin.end(), closed),
    async run(code, timeoutMs) {
      const end = `end-of-block-${++count}`;
      const file = join(scratch, `block-${process.pid}-${count}.sh`);
      writeFileSync(file, `${code}\n`);
      written.stdout = written.stderr = '';
      child.stdin.write(`. '${file}' < /dev/null\nprintf '\\n${end} %s\\n' "$?"\nprintf '\\n${end}\\n' >&2\n`);
      const deadline = Date.now() + timeoutMs;
      const ending = new RegExp(`\\n${end} (\\d+)\\n`);
      const quiet = `\n${end}\n`;
      while (!ending.test(written.stdout) || !written.stderr.includes(quiet)) {
        if (child.exitCode !== null) throw new Error(`The terminal closed:\n${all()}`);
        if (Date.now() > deadline) {
          process.kill(-child.pid, 'SIGKILL');
          throw new Error(`It did not end in ${timeoutMs / 1000} seconds:\n${all()}`);
        }
        await wait(20);
      }
      const [found, status] = ending.exec(written.stdout);
      written.stdout = written.stdout.slice(0, written.stdout.indexOf(found));
      written.stderr = written.stderr.slice(0, written.stderr.indexOf(quiet));
      return { output: all(), status: Number(status) };
    },
  };
}

/** Changes the lines of `.env` that the guide says, or adds the ones that are not there. */
function changeSettings(file, lines) {
  let content = existsSync(file) ? readFileSync(file, 'utf8') : '';
  for (const line of lines.split('\n').filter(Boolean)) {
    const name = line.slice(0, line.indexOf('='));
    const there = new RegExp(`^${name}=.*$`, 'm');
    content = there.test(content) ? content.replace(there, () => line) : `${content.trimEnd()}\n${line}\n`;
  }
  writeFileSync(file, content);
}

/** Orders that only look can be run again, as a person who looks once more. The others are run once. */
function onlyLooks(code) {
  const changes = /docker (run|rm|compose (?!ps|logs))|python3 |sed -i|-X (PUT|DELETE)|=\$\(|-F /;
  const asked = [...code.matchAll(/-X POST \S+?8080(\/\S+)/g)].map(([, path]) => path);
  return !changes.test(code) && asked.every((path) => /^\/(chat\/find|voip\/(history|status))/.test(path));
}

// The test has five minutes for each guide: before, a command that does not end says which one it is.
const USUAL = 4 * 60_000;
const LONG = 25 * 60_000;

/**
 * Follows the steps of `guide`. `before` is what the person does with their phone or their files before the step that has
 * that text, `says` what they should see where the guide tells it in a sentence, and `changes` what they write in place of
 * an example. `skips` says if a step is left for another place, and `patienceMs` how long the person goes on looking.
 */
export async function follow(
  { guide, sections, before = {}, says = {}, changes = {} },
  { folder, terminal, person, port, patienceMs = 30_000, skips, report },
) {
  const written = [...Object.entries(changes), ['localhost:8080', `localhost:${port}`]];
  const here = (text) => written.reduce((all, [example, own]) => all.replaceAll(example, () => own), text);
  const hands = Object.entries(before);
  const seen = Object.entries(says);
  let done = 0;

  for (const step of stepsOf(readFileSync(guide, 'utf8'), sections)) {
    const where = `${guide}:${step.line}`;
    if (step.kind === 'save') writeFileSync(join(folder(), step.name), here(step.code));
    if (step.kind === 'settings') changeSettings(join(folder(), '.env'), step.code);
    if (step.kind !== 'run') continue;

    const whole = [step.code, ...step.answers.map(({ code }) => code)].join('\n');
    const hand = hands.length && whole.includes(hands[0][0]) ? hands.shift()[1] : undefined;
    if (seen.length && step.code.includes(seen[0][0])) step.answers.push({ language: 'text', code: seen.shift()[1] });
    if (skips(step.code)) {
      report({ where, code: step.code, skipped: true });
      continue;
    }
    await hand?.(person);

    const started = Date.now();
    const deadline = started + patienceMs;
    let result;
    let missing;
    do {
      if (result) await wait(500);
      result = await terminal.run(
        here(step.code),
        /--build|docker compose build|git pull/.test(step.code) ? LONG : USUAL,
      );
      missing = result.status ? [`the status 0, and it was ${result.status}`] : missingIn(step, result.output);
    } while (missing.length && onlyLooks(step.code) && Date.now() < deadline);

    report({ where, code: step.code, seconds: (Date.now() - started) / 1000, missing });
    if (missing.length) {
      throw new Error(
        `${where}\n\n${step.code}\n\nshould give:\n${missing.join('\n')}\n\nand gave:\n${result.output.slice(-3000)}`,
      );
    }
    done++;
  }
  const left = [...hands, ...seen].map(([text]) => text);
  if (left.length) throw new Error(`${guide} no longer has the step with: ${left.join(', ')}`);
  return done;
}
