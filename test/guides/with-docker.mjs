// The part of with-docker.sh that runs inside the computer. It follows test/guides/journey.mjs with the real Docker, and
// writes one line for each command.
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { journey, personWith } from './journey.mjs';
import { follow, openTerminal } from './run.mjs';

const SOURCE = '/source';
const REMOTE = '/remote/yapyeti.git';
const home = homedir();
const folder = join(home, 'yapyeti');
process.chdir(SOURCE);

// The repository that the README downloads is this one, and not the one of the internet.
const env = {
  ...process.env,
  PATH: `/guides/bin:${process.env.PATH}`,
  HOME: home,
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'url.file:///remote/.insteadOf',
  GIT_CONFIG_VALUE_0: 'https://github.com/yapyeti/',
};
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: REMOTE });
function publish(message) {
  git('add', '-A');
  git('commit', '-qm', message, '--allow-empty');
}
if (!existsSync(REMOTE)) {
  mkdirSync(REMOTE, { recursive: true });
  cpSync(SOURCE, REMOTE, { recursive: true });
  // The report of another run is not part of what is published.
  rmSync(join(REMOTE, 'test/guides/report.txt'), { force: true });
  git('init', '-q', '-b', 'main');
  publish('The version of these guides');
}

// The commands are the ones of the guide. This only adds the simulated WhatsApp to the file of the API.
mkdirSync('/guides/bin', { recursive: true });
writeFileSync(
  '/guides/bin/docker',
  `#!/bin/sh
if [ "$1" = compose ] && [ "$2" != -f ] && [ -f docker-compose.yaml ]; then
  shift
  set -- -f ${SOURCE}/test/guides/simulated.yaml "$@"
  [ ! -f docker-compose.override.yaml ] || set -- -f docker-compose.override.yaml "$@"
  set -- compose -f docker-compose.yaml "$@"
fi
exec /usr/local/bin/docker "$@"
`,
  { mode: 0o755 },
);

const run = promisify(execFile);
/** The control servers of the simulated WhatsApp only listen inside the container of the API. */
const control = (port) => async (path, body) => {
  const ask = `const [, path, body] = process.argv;
    fetch('http://127.0.0.1:${port}/' + path, body ? { method: 'POST', body } : {})
      .then((answer) => answer.text()).then((text) => console.log(text))`;
  const args = ['exec', 'yapyeti_api', 'node', '-e', ask, path, ...(body ? [JSON.stringify(body)] : [])];
  const { stdout } = await run('docker', args, { timeout: 20_000 });
  return JSON.parse(stdout);
};

const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !journey.some(({ guide }) => guide === name));
if (unknown.length) {
  console.log(
    `Nobody follows ${unknown.join(', ')}. The guides are:\n${[...new Set(journey.map(({ guide }) => guide))].join('\n')}`,
  );
  process.exit(2);
}
const parts = journey.filter(({ guide }) => !asked.length || asked.includes(guide));
const failed = [];
let commands = 0;
const began = Date.now();

for (const part of parts) {
  console.log(`\n${part.guide}${part.sections ? ` (${part.sections.join(', ')})` : ''}`);
  const place = () => (existsSync(folder) ? folder : home);
  const terminal = openTerminal({ shell: 'bash', cwd: place(), env, scratch: '/tmp' });
  const person = personWith({
    whatsapp: control(18091),
    voip: control(18092),
    folder: place,
    terminal: () => terminal,
    port: 8080,
    publishes: () => publish('Another version'),
  });
  try {
    await follow(part, {
      folder: place,
      terminal,
      person,
      port: 8080,
      // The echo downloads its packages when it starts.
      patienceMs: 120_000,
      skips: () => false,
      report: ({ where, code, seconds, missing }) => {
        commands++;
        const first = code.split('\n').find((line) => line.trim());
        console.log(
          `  ${missing.length ? 'FAILED' : 'ok'}  ${seconds.toFixed(1).padStart(6)} s  ${where}  ${first.slice(0, 90)}`,
        );
      },
    });
  } catch (error) {
    failed.push(part.guide);
    console.log(error.message);
  } finally {
    await terminal.close();
  }
}

const minutes = ((Date.now() - began) / 60_000).toFixed(1);
console.log(
  `\n${commands} blocks of commands in ${minutes} minutes. ${failed.length ? `FAILED: ${failed.join(', ')}` : 'All went as the guides say.'}`,
);
process.exitCode = failed.length ? 1 : 0;
