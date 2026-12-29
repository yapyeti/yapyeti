import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

// Instead of the container: what gitleaks 8.30.1 does with its arguments, `git log -p -U0 <log-opts>`, with the same variables.
const DOCKER = `#!/usr/bin/env bash
[ "$1" = run ] || exit 0
while [ $# -gt 0 ]; do
  case $1 in
    -e) export "$2"; shift ;;
    --log-opts=*) options=\${1#*=} ;;
    --ignore-gitleaks-allow) echo 'comments do not count' ;;
  esac
  last=$1; shift
done
[ "$GIT_OBJECT_DIRECTORY" != /tmp ] || export GIT_OBJECT_DIRECTORY=$FAKE_TMP
git -C "$last" log -p -U0 $options && echo 'INF 9 commits scanned.'
`;

let folder: string;
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (file: string, text: string) => writeFileSync(join(repo, file), text);
const commit = (message: string) => (git('add', '.'), git('commit', '-q', '-m', message));
function branch(name: string, file: string, text: string) {
  git('checkout', '-q', '-b', name, 'base');
  write(file, text);
  commit(name);
}
function secrets(settings: Record<string, string> = { GATE_BASE: 'base' }) {
  // As in the container, where the history is read only.
  execFileSync('chmod', ['-R', 'a-w', join(repo, '.git/objects')]);
  const env = { PATH: `${join(folder, 'bin')}:${process.env.PATH}`, HOME: folder, FAKE_TMP: join(folder, 'tmp'), REPORT_DIR: join(folder, 'report'), ...settings };
  const { status, stdout } = spawnSync('bash', ['test/load/gate.sh', 'secrets'], { cwd: repo, env, encoding: 'utf8' });
  return { status, stdout };
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'load-gate-'));
  repo = join(folder, 'repo');
  for (const name of ['bin', 'tmp', 'repo/test/load/lib']) mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, 'bin/docker'), DOCKER);
  chmodSync(join(folder, 'bin/docker'), 0o755);
  for (const file of ['gate.sh', 'compose.yaml', 'known-failures.json', 'lib/image.sh']) {
    cpSync(fileURLToPath(new URL(file, import.meta.url)), join(repo, 'test/load', file));
  }
  write('.gitignore', 'report');
  write('shared.txt', 'base\n');
  git('init', '-q');
  commit('base');
  git('branch', 'base');
});
afterEach(() => {
  execFileSync('chmod', ['-R', 'u+w', folder]);
  rmSync(folder, { recursive: true, force: true });
});

it('looks at what only a merge brings, with a conflict or without it', () => {
  branch('one', 'one.txt', 'one\n');
  branch('two', 'two.txt', 'two\n');
  git('merge', '-q', '--no-commit', '--no-ff', 'one');
  write('two.txt', 'two\nonly in the clean merge\n');
  commit('clean merge');
  branch('left', 'shared.txt', 'left\n');
  branch('right', 'shared.txt', 'right\n');
  expect(() => git('merge', '-q', 'left')).toThrow();
  write('shared.txt', 'only in the solved conflict\n');
  commit('solved conflict');
  git('merge', '-q', '-m', 'all', 'two');

  const { status, stdout } = secrets();
  expect(stdout).toContain('+only in the clean merge');
  expect(stdout).toContain('+only in the solved conflict');
  expect(status).toBe(0);
});

it('does not let a comment of the branch hide a key', () => {
  branch('one', 'one.txt', 'one\n');
  expect(secrets().stdout).toContain('comments do not count');
});

it('starts from main, unless it is told which branch is already audited', () => {
  branch('audited', 'audited.txt', 'audited\n');
  git('update-ref', 'refs/remotes/origin/main', 'base');
  git('checkout', '-q', '-b', 'work');
  write('new.txt', 'new\n');
  commit('new');
  expect(secrets({}).stdout).toContain('commits checked: 2');
  expect(secrets({ GATE_BASE: 'audited' }).stdout).toContain('commits checked: 1');
  // The audited branch itself, from where its history starts.
  expect(secrets({ GATE_BASE: 'HEAD' }).stdout).toContain('commits checked: 2');
  expect(secrets({ GATE_BASE: 'HEAD', GATE_ROOT: 'audited' }).stdout).toContain('commits checked: 1');
  expect(secrets({ GATE_BASE: 'HEAD', GATE_ROOT: 'HEAD' })).toMatchObject({ status: 1, stdout: expect.stringContaining('GATE_ROOT says') });
});

it('refuses a merge of three branches, which git does not compare', () => {
  for (const name of ['one', 'two', 'three']) branch(name, `${name}.txt`, name);
  git('merge', '-q', '-m', 'octopus', 'one', 'two');
  expect(secrets()).toMatchObject({ status: 1, stdout: expect.stringContaining('merge them one by one') });
});

it('gives the unit tests a /tmp in memory, where they can also run what they write', () => {
  writeFileSync(join(folder, 'bin/docker'), '#!/usr/bin/env bash\necho "docker $*"\n');
  const env = { PATH: `${join(folder, 'bin')}:${process.env.PATH}`, HOME: folder, REPORT_DIR: join(folder, 'report') };
  const { status, stdout } = spawnSync('bash', ['test/load/gate.sh', 'unit'], { cwd: repo, env, encoding: 'utf8' });
  expect(status).toBe(0);
  expect(stdout).toMatch(/^docker run .*--tmpfs \/tmp:exec .*node test\/load\/tests\.mjs$/m);
});

it('a known check of the image without its message does not accept any error', () => {
  const check = (message: string) => {
    write('test/load/known-failures.json', `{\n  "image": {\n    "starts": { "id": "BUG-1", "message": "${message}" }\n  }\n}\n`);
    const script = `. test/load/lib/image.sh; check starts sh -c 'echo broken; exit 1'`;
    return execFileSync('bash', ['-c', script], { cwd: repo, encoding: 'utf8' });
  };
  expect(check('broken')).toContain('known    starts (BUG-1)');
  for (const message of ['', ' ', 'other']) expect(check(message)).toContain('RED      starts');
});
