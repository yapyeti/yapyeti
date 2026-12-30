import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** The blocks of a guide that a person pastes in a terminal. */
const blocksOf = (file: string) =>
  [...readFileSync(file, 'utf8').matchAll(/^( *)```bash\n([\s\S]*?)^ *```/gm)].map(([, indent, body]) =>
    body.replace(new RegExp(`^${indent}`, 'gm'), ''),
  );
const blockWith = (file: string, ...parts: string[]) => {
  const found = blocksOf(file).filter((block) => parts.every((part) => block.includes(part)));
  expect(found, `${file}: ${parts}`).toHaveLength(1);
  return found[0];
};

const guides = [
  'README.md',
  'docs/from-evolution-api.md',
  'docs/operations.md',
  'docs/web-panel.md',
  ...readdirSync('docs/voice').map((file) => `docs/voice/${file}`),
].filter((file) => file.endsWith('.md'));

const install = () => blockWith('README.md', 'git clone', 'sed -i');
const withoutDocker = () => blockWith('README.md', 'git clone', 'npm ci');
const moving = () => blockWith('docs/from-evolution-api.md', 'git clone');

// Interactive, as a terminal is: zsh only takes `#` as text there. The machine of GitHub has no zsh.
const bash = ['--norc', '--noprofile', '-i'];
// The one of macOS, which is the 3.2, is not always the first of the PATH.
const shells = { bash, zsh: ['-f', '-i'], ...(process.platform === 'darwin' && { '/bin/bash': bash }) };
const installed = (shell: string) => spawnSync(shell, ['-c', ':']).status === 0;

const foreign = {
  '.env': 'AUTHENTICATION_API_KEY=\nPOSTGRES_PASSWORD=\nOF=another program\n',
  '.env.bak': 'the copy of another program\n',
  '.env.example': 'the example of another program\n',
  'docker-compose.override.example.yaml': 'the example of another program\n',
  'docker-compose.override.yaml': 'the settings of another program\n',
};

let root: string;
let here: string;
let env: NodeJS.ProcessEnv;

const write = (folder: string, files: Record<string, string>) => {
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), content);
};
const contentOf = (folder: string): Record<string, string> =>
  Object.fromEntries(
    (readdirSync(folder, { recursive: true }) as string[])
      .filter((file) => statSync(join(folder, file)).isFile())
      .map((file) => [file, readFileSync(join(folder, file), 'utf8')]),
  );
/** What docker and npm were asked for, and in which folder. */
const calls = () => (existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : '');

// Not with spawnSync: vitest takes a file that does not answer in a minute for a broken one.
const paste = async (shell: string, block: string, extra: NodeJS.ProcessEnv = {}) => {
  const terminal = spawn(shell, shells[shell as keyof typeof shells], {
    cwd: here,
    env: { ...env, ...extra },
    // Without the terminal of who runs the tests, which an interactive shell would take.
    detached: true,
  });
  const written = Promise.all([text(terminal.stdout), text(terminal.stderr), once(terminal, 'close')]);
  terminal.stdin.end(`${block}\nprintf 'still open in %s\\n' "$PWD"\n`);
  const [output, errors] = await written;
  return { folder: /still open in (.+)/.exec(output)?.[1], errors };
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'install-blocks-')));
  here = join(root, 'here');
  mkdirSync(here);

  // The real git, which finds the repository in this folder and not on the internet.
  const remote = join(root, 'remote');
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: join(remote, 'yapyeti.git'), env, stdio: 'pipe' });
  const bin = join(root, 'bin');
  env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    CALLS: join(root, 'calls'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.file://${remote}/.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/yapyeti/',
  };
  write(join(remote, 'yapyeti.git'), { '.env.example': readFileSync('.env.example', 'utf8') });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'test');

  write(bin, {});
  for (const name of ['docker', 'npm']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "$PWD: ${name} $*" >> "$CALLS"\n[ "$FAILS" != "${name} $1" ]\n`);
    chmodSync(join(bin, name), 0o755);
  }
}, 60_000);
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe.each(Object.keys(shells).filter(installed))(
  'the blocks to install, pasted in %s',
  { timeout: 60_000 },
  (shell) => {
    it('leave a new installation with its own keys', async () => {
      const { folder, errors } = await paste(shell, install());
      const file = join(here, 'yapyeti/.env');
      const written = readFileSync(file, 'utf8');
      const keys = ['AUTHENTICATION_API_KEY', 'POSTGRES_PASSWORD'].map(
        (name) => new RegExp(`^${name}=([0-9a-f]{64})$`, 'm').exec(written)?.[1],
      );

      expect(keys.filter(Boolean), errors).toHaveLength(2);
      expect(new Set(keys).size).toBe(2);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(existsSync(`${file}.bak`)).toBe(false);
      expect(folder).toBe(join(here, 'yapyeti'));
    });

    it('without Docker, prepare everything in the new folder', async () => {
      const { folder, errors } = await paste(shell, withoutDocker());
      const asked = calls().trim().split('\n');

      expect(asked, errors).toHaveLength(2);
      for (const call of asked) expect(call).toContain(`${join(here, 'yapyeti')}: `);
      expect(existsSync(join(here, 'yapyeti/.env'))).toBe(true);
      expect(folder).toBe(join(here, 'yapyeti'));
    });

    it.each([
      ['with Docker', install],
      ['without Docker', withoutDocker],
    ])('%s, touch nothing if the folder already exists', async (_, block) => {
      write(here, foreign);
      write(join(here, 'yapyeti'), foreign);
      const before = contentOf(here);
      const { folder, errors } = await paste(shell, block());

      expect(errors).toContain('already exists');
      expect(contentOf(here)).toEqual(before);
      expect(calls()).toBe('');
      expect(folder).toBe(here);
    });

    it.each([
      ['with Docker', install],
      ['without Docker', withoutDocker],
    ])('%s, touch nothing if the download fails', async (_, block) => {
      write(here, foreign);
      const { folder } = await paste(shell, block(), { GIT_CONFIG_KEY_0: `url.file://${root}/nowhere/.insteadOf` });

      expect(contentOf(here)).toEqual(foreign);
      expect(calls()).toBe('');
      expect(folder).toBe(here);
    });

    it('do not download anything without OpenSSL, which would leave the keys empty', async () => {
      write(join(root, 'bin'), { openssl: '#!/bin/sh\nexit 127\n' });
      chmodSync(join(root, 'bin/openssl'), 0o755);
      await paste(shell, install());

      expect(contentOf(here)).toEqual({});
    });

    const published = () => blockWith('README.md', 'releases/latest/download', 'mkdir yapyeti');
    const download = () => {
      const stub = [
        '#!/bin/sh',
        'echo "$PWD: curl $*" >> "$CALLS"',
        '[ "$FAILS" != curl ] || exit 22',
        'while [ $# -gt 2 ]; do if [ "$1" = -o ]; then out=$2; url=$3; fi; shift; done',
        '[ -n "$out" ] || exit 0',
        `case $url in */env.example) cat '${resolve('.env.example')}' ;; *) echo services: ;; esac > "$out"`,
      ];
      write(join(root, 'bin'), { curl: `${stub.join('\n')}\n` });
      chmodSync(join(root, 'bin/curl'), 0o755);
    };

    it('without building, leave a new installation with its own keys', async () => {
      download();
      const { folder, errors } = await paste(shell, published());
      const file = join(here, 'yapyeti/.env');
      const written = readFileSync(file, 'utf8');
      const keys = ['AUTHENTICATION_API_KEY', 'POSTGRES_PASSWORD'].map(
        (name) => new RegExp(`^${name}=([0-9a-f]{64})$`, 'm').exec(written)?.[1],
      );

      expect(keys.filter(Boolean), errors).toHaveLength(2);
      expect(new Set(keys).size).toBe(2);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readdirSync(join(here, 'yapyeti')).sort()).toEqual(['.env', 'docker-compose.yaml']);
      expect(calls()).toContain(`${join(here, 'yapyeti')}: docker compose up -d --wait`);
      expect(folder).toBe(join(here, 'yapyeti'));
    });

    it.each([
      ['the folder already exists', () => write(join(here, 'yapyeti'), foreign), {}],
      ['the download fails', () => {}, { FAILS: 'curl' }],
    ])('without building, start nothing and keep what there was if %s', async (_, prepare, extra) => {
      download();
      write(here, foreign);
      prepare();
      const before = contentOf(here);
      await paste(shell, published(), extra);

      expect(contentOf(here)).toEqual(before);
      expect(calls()).not.toContain(': docker ');
    });

    it('do not start a build that failed', async () => {
      await paste(shell, blockWith('README.md', 'npm run start:prod'), { FAILS: 'npm run' });

      expect(calls().trim().split('\n')).toEqual([`${here}: npm run db:generate`]);
    });

    it('coming from Evolution API, use its settings, and can be run again after an error', async () => {
      const old = join(here, 'evolution-api');
      const backup = join(root, 'backup');
      write(old, foreign);
      write(backup, { '.env': 'KEY=old\n' });
      write(join(here, 'yapyeti'), foreign);
      const script = `cd "$OLD"\n${moving()}`;
      const extra = { OLD: old, BACKUP: backup, PROJECT: 'evolution' };
      const before = contentOf(here);

      // Twice in the same terminal: it does not go up one more folder each time.
      expect((await paste(shell, `${script}\n${moving()}`, extra)).folder).toBe(here);
      expect(contentOf(here)).toEqual(before);
      expect(readdirSync(root)).not.toContain('yapyeti');

      rmSync(join(here, 'yapyeti'), { recursive: true });
      expect((await paste(shell, script, extra)).folder).toBe(join(here, 'yapyeti'));
      expect(readFileSync(join(here, 'yapyeti/.env'), 'utf8')).toBe('KEY=old\n\nCOMPOSE_PROJECT_NAME=evolution\n');
      expect(contentOf(old)).toEqual(foreign);
    });

    it.each(['PROJECT', 'BACKUP', 'OLD'])(
      'coming from Evolution API in a new terminal, ask for %s first',
      async (name) => {
        write(here, foreign);
        write(join(root, 'backup'), { '.env': 'KEY=old\n' });
        const values = { OLD: join(here, 'old'), BACKUP: join(root, 'backup'), PROJECT: 'evolution' };
        const { folder, errors } = await paste(shell, moving(), { ...values, [name]: '' });

        expect(errors).toContain(`write ${name} first`);
        expect(contentOf(here)).toEqual(foreign);
        expect(folder).toBe(here);
      },
    );

    it('coming from Evolution API, make no folder for the copy without the name of the project', async () => {
      const { folder } = await paste(shell, blockWith('docs/from-evolution-api.md', 'mkdir'), {
        FAILS: 'docker inspect',
      });

      expect(readdirSync(root).filter((name) => name.startsWith('evolution-backup'))).toEqual([]);
      expect(folder).toBe(here);
    });

    it.each([
      ['asterisk', 'voip-asterisk-connector'],
      ['vapi', 'voip-vapi-connector'],
      ['browser-phone', 'voip-browser-phone'],
    ])('make the .env of the connector of %s once', async (name, tool) => {
      const connector = join(here, `tools/${tool}`);
      const block = blockWith(`docs/voice/${name}.md`, 'cd tools/');
      write(connector, { '.env.example': 'CONNECTOR_TOKEN=\n' });

      expect((await paste(shell, block)).folder).toBe(connector);
      expect(contentOf(connector)['.env']).toBe('CONNECTOR_TOKEN=\n');
      write(connector, { '.env': 'CONNECTOR_TOKEN=mine\n' });
      await paste(shell, block);
      expect(contentOf(connector)['.env']).toBe('CONNECTOR_TOKEN=mine\n');
    });

    it.each(['asterisk', 'vapi', 'browser-phone'])(
      'join the connector of %s to the network, and keep the settings that it had',
      async (name) => {
        const block = blockWith(`docs/voice/${name}.md`, 'docker-compose.override.yaml');
        write(here, { 'docker-compose.override.yaml': 'of another program\n' });
        await paste(shell, block);
        expect(calls(), 'in a folder that is not the one of the connector').toBe('');
        rmSync(join(here, 'docker-compose.override.yaml'));

        write(here, { 'docker-compose.override.example.yaml': 'the example\n' });
        await paste(shell, block);
        expect(contentOf(here)['docker-compose.override.yaml']).toBe('the example\n');
        expect(calls()).toContain('docker compose up -d');

        write(here, foreign);
        await paste(shell, block);
        expect(contentOf(here)).toEqual(foreign);
      },
    );

    it('make the .env of the panel once, join it to the network, and keep the settings that it had', async () => {
      const panel = join(here, 'tools/web-panel');
      const [first, network] = ['install -m 600', 'docker-compose.override.yaml'].map((part) =>
        blockWith('docs/web-panel.md', part),
      );
      write(panel, { '.env.example': 'INSTANCE_KEY=\n', 'docker-compose.override.example.yaml': 'the example\n' });
      expect((await paste(shell, `${first}\n${network}`)).folder).toBe(panel);
      expect(contentOf(panel)).toMatchObject({
        '.env': 'INSTANCE_KEY=\n',
        'docker-compose.override.yaml': 'the example\n',
      });
      expect(statSync(join(panel, '.env')).mode & 0o777).toBe(0o600);
      expect(calls()).toContain('docker compose up -d');

      write(panel, { '.env': 'INSTANCE_KEY=mine\n', 'docker-compose.override.yaml': 'my settings\n' });
      await paste(shell, `${first}\n${network}`);
      expect(contentOf(panel)).toMatchObject({
        '.env': 'INSTANCE_KEY=mine\n',
        'docker-compose.override.yaml': 'my settings\n',
      });
    });

    // Also the blocks that somebody writes later.
    it.each([
      ['with an .env', foreign],
      ['with only its example', { '.env.example': 'the example of another program\n' }],
    ])('and every other one that goes into a folder, touch nothing in another one %s', async (_, files) => {
      write(here, files);
      write(join(here, 'yapyeti'), files);
      const before = contentOf(here);
      const entering = guides.flatMap((file) =>
        blocksOf(file)
          .filter((block) => /^\s*(?:cd|git clone) /m.test(block))
          .map((block) => ({ file, block })),
      );
      const gone = { OLD: join(root, 'gone/old'), BACKUP: join(root, 'gone/backup'), PROJECT: 'evolution' };

      expect(entering.length).toBeGreaterThan(6);
      for (const { file, block } of entering) {
        const { folder } = await paste(shell, block, gone);
        expect(contentOf(here), `${file}:\n${block}`).toEqual(before);
        expect(calls(), `${file}:\n${block}`).toBe('');
        expect(folder, `${file}:\n${block}`).toBe(here);
      }
    });
  },
);
