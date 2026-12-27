import { execFileSync, spawnSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { journey, personWith } from '../guides/journey.mjs';
import { follow, openTerminal } from '../guides/run.mjs';
import { knows, stopAll } from '../guides/stand-in.mjs';
import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, REDIS_URI } from './env';

// The guides, as somebody with a new computer follows them: their commands are pasted as they are written, in one terminal,
// and what comes has to be what the guide shows. Only two things are not the real ones: WhatsApp, and Docker, whose
// containers are programs of this computer. test/guides/with-docker.sh does the same with the real Docker.
const PORT = API_PORT + 1;
const WHATSAPP_PORT = API_PORT + 2;
const VOIP_PORT = API_PORT + 3;
const PORTS = { 'receiver:3000': API_PORT + 4, 'voice-echo:8096': API_PORT + 5 };
const databaseName = `guides_${Date.now().toString(36)}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'yapyeti-guides-')));
const state = join(root, 'containers');
const home = join(root, 'home');
const folder = join(home, 'yapyeti');
/** The shell of whoever uses this system. */
const shell = process.platform === 'darwin' ? 'zsh' : 'bash';
const missing = [shell, 'curl', 'git', 'openssl', 'python3'].filter((name) => spawnSync(name, ['--version']).error);

/** What only the real Docker can do. A new one here is a step that this test does not run. */
const ONLY_WITH_DOCKER = [
  'docs/production.md: docker compose ps',
  // Make a copy, restore it, update, go back, and what to do when a migration stops halfway.
  'docs/operations.md: docker compose stop',
  'docs/operations.md: docker compose up',
  'docs/operations.md: git pull',
  'docs/operations.md: docker compose build',
  'docs/operations.md: docker compose stop',
  'docs/operations.md: docker compose run',
  'docs/operations.md: docker compose logs',
  'docs/operations.md: docker system df',
  // Why it does not start, and the password of the database.
  'README.md: docker compose ps',
  'README.md: docker compose stop',
];
const commandsOfDocker = (code: string) =>
  [...code.matchAll(/(?<=^|[ (])docker ([^\n|&<>]*)/gm)].map(([, command]) => command.trim());
const skips = (code: string) => /git pull/.test(code) || commandsOfDocker(code).some((command) => !knows(command));

let env: NodeJS.ProcessEnv;

beforeAll(() => {
  if (missing.length) return;
  // The repository that the README downloads: the files of this one that the guides use.
  const remote = join(root, 'remote/yapyeti.git');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: remote, env, stdio: 'pipe' });
  for (const path of [remote, state, home, join(root, 'bin')]) mkdirSync(path, { recursive: true });
  cpSync('.env.example', join(remote, '.env.example'));
  cpSync('tools/voip-connector-example', join(remote, 'tools/voip-connector-example'), { recursive: true });
  const standIn = `#!/bin/sh\nexec '${process.execPath}' '${resolve('test/guides/stand-in.mjs')}' "$@"\n`;
  writeFileSync(join(root, 'bin/docker'), standIn, { mode: 0o755 });

  env = {
    PATH: `${join(root, 'bin')}:${process.env.PATH}`,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.file://${join(root, 'remote')}/.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/yapyeti/',
    GUIDES_STATE: state,
    GUIDES_OWNER: String(process.pid),
    GUIDES_PORTS: JSON.stringify(PORTS),
    // What docker-compose.yaml gives to the API, with the servers of this suite.
    GUIDES_API: JSON.stringify({
      DATABASE_CONNECTION_URI: DATABASE_URI,
      CACHE_REDIS_URI: REDIS_URI,
      CACHE_REDIS_PREFIX_KEY: databaseName,
      SERVER_PORT: String(PORT),
      SERVER_URL: `http://localhost:${PORT}`,
      VOIP_RECORDINGS_DIR: join(root, 'recordings'),
      SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
      SIMULATED_VOIP_PORT: String(VOIP_PORT),
      SIMULATED_WHATSAPP_PHONE: 'unlinked',
    }),
  };
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'test');
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], {
    env: {
      ...process.env,
      DATABASE_CONNECTION_URI: DATABASE_URI,
      PRISMA_MIGRATIONS_DIR: './prisma/postgresql-migrations',
    },
    stdio: 'pipe',
  });
});

afterAll(async () => {
  await stopAll(state, ['api', 'receiver', 'voice-echo']);
  rmSync(root, { recursive: true, force: true });
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

const control = (port: number) => async (path: string, body?: unknown) => {
  const answer = await fetch(`http://127.0.0.1:${port}/${path}`, {
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return answer.json();
};

// Without them the guides are skipped below, and a gate would be green without having followed any.
it.runIf(process.env.CI)('the machine of the gate has what the guides need', () => {
  expect(missing).toEqual([]);
});

// One after another, on the same installation: a guide that fails leaves the next ones without theirs.
describe.skipIf(missing.length)(
  `the guides, followed in ${shell}${missing.length ? `, without ${missing}` : ''}`,
  () => {
    const left: string[] = [];
    /** The global keys that `.env` has had: a guide changes it. */
    const keys = new Set<string>();

    it.each(journey.map((part) => [`${part.guide}${part.sections ? `: ${part.sections[0]}` : ''}`, part] as const))(
      '%s',
      { timeout: 300_000 },
      async (_, part) => {
        const place = () => (existsSync(folder) ? folder : home);
        const terminal = openTerminal({ shell, cwd: place(), env, scratch: root });
        const person = personWith({
          whatsapp: control(WHATSAPP_PORT),
          voip: control(VOIP_PORT),
          folder: place,
          terminal: () => terminal,
          port: PORT,
        });
        try {
          await follow(part, {
            folder: place,
            terminal,
            person,
            port: PORT,
            skips,
            report: ({ skipped, code }: { skipped?: boolean; code: string }) => {
              const command = `docker ${commandsOfDocker(code).find((name) => !knows(name))}`
                .split(' ')
                .slice(0, 3)
                .join(' ');
              if (skipped) left.push(`${part.guide}: ${/git pull/.test(code) ? 'git pull' : command}`);
            },
          });
          keys.add(/^AUTHENTICATION_API_KEY=(.+)$/m.exec(readFileSync(join(folder, '.env'), 'utf8'))[1]);
        } finally {
          await terminal.close();
        }
      },
    );

    it('leave to the real Docker only what needs it', () => {
      expect(left).toEqual(ONLY_WITH_DOCKER);
    });

    it('write no key in the log of the API', () => {
      const log = readFileSync(join(state, 'api.log'), 'utf8');
      expect(keys.size).toBe(2);
      expect([...keys].filter((key) => log.includes(key))).toEqual([]);
    });
  },
);
