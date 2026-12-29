import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const folder = 'tools/web-panel';
const read = (file: string) => readFileSync(`${folder}/${file}`, 'utf8');

describe('the files that install the web panel', () => {
  it('take every setting of the .env, which has none filled in', () => {
    const compose = read('docker-compose.yaml');
    const settings = [...read('.env.example').matchAll(/^(\w+)=(.*)$/gm)];

    expect(settings.length).toBeGreaterThan(8);
    for (const [, name, value] of settings) {
      expect(compose).toContain(`      ${name}: \${${name}:`);
      expect(value, name).toBe('');
    }
    const inCode = [...read('settings.mjs').matchAll(/(?:text|number)\('(\w+)'|env\.(\w+)/g)].map(([, a, b]) => a ?? b);
    const documented = [...settings.map(([, name]) => name), 'HOST', 'PORT'];
    expect([...new Set(inCode)].filter((name) => !documented.includes(name))).toEqual([]);
  });

  it('only let the proxy of this computer in, and share the network of the connectors', () => {
    const addresses = [...read('docker-compose.yaml').matchAll(/^ {6}- '(\S+):\d+:\d+'/gm)].map(
      ([, address]) => address,
    );
    expect(addresses).toEqual(['127.0.0.1']);
    const [, name] = /name: \$\{EVOLUTION_NETWORK:-([\w-]+)\}/.exec(read('docker-compose.override.example.yaml'));
    expect(readFileSync('docker-compose.yaml', 'utf8')).toContain(`\n  connectors:\n    name: ${name}\n`);
  });

  it('put in the image everything that the panel loads, and nothing of its tests', () => {
    const dockerfile = read('Dockerfile');
    const own = readdirSync(folder).filter((file) => /\.mjs$|^package\.json$/.test(file));
    expect(own.length).toBeGreaterThan(10);
    for (const file of own) expect(dockerfile.split(/^FROM /m).at(-1)).toContain(`${folder}/${file} `);
    expect(dockerfile).toContain(`COPY ${folder}/page ./page`);

    // From the phone in the browser, what the page uses and nothing else.
    const phone = 'tools/voip-browser-phone/page';
    const ofPhone = [...read('panel.mjs').matchAll(/ofPhone\('([^']+)'/g)].map(([, file]) => `${phone}/${file}`);
    expect(dockerfile).toContain(`COPY ${phone} /voip-browser-phone/page`);
    const taken = [...read('Dockerfile.dockerignore').matchAll(/^!(tools\/voip-browser-phone.*)$/gm)];
    expect(ofPhone.length).toBeGreaterThan(5);
    expect(taken.map(([, file]) => file).sort()).toEqual(ofPhone.sort());
    expect(dockerfile).not.toMatch(/e2e|load|test\//);
  });

  it('have the client of this repository, and never the package of somebody else with that name', () => {
    const { dependencies } = JSON.parse(read('package.json'));
    expect(dependencies).toEqual({ '@yapyeti/sdk': 'file:../../sdk/typescript' });
    const { packages } = JSON.parse(read('package-lock.json'));
    expect(packages['node_modules/@yapyeti/sdk']).toEqual({ resolved: '../../sdk/typescript', link: true });
  });

  it('take people to the public project, and to files that it has', () => {
    const panel = read('panel.mjs');
    const { repository } = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(/^const PROJECT = '(.*)';$/m.exec(panel)?.[1]).toBe(
      `${repository.url.replace(/^git\+|\.git$/g, '')}/blob/main`,
    );
    const linked = [...panel.matchAll(/\$\{PROJECT\}\/([^`]+)`/g)].map(([, file]) => file);
    expect(linked.length).toBeGreaterThan(2);
    expect(linked.filter((file) => !existsSync(file))).toEqual([]);
  });

  it('have the icon and the logos of the brand as they were drawn, and the phone in the browser the same ones', () => {
    const drawn = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16);
    for (const page of [folder, 'tools/voip-browser-phone']) {
      const files = ['icon', 'logo-light', 'logo-dark'].map((name) => drawn(`${page}/page/${name}.svg`));
      expect(files, page).toEqual(['7531038907e18771', '6b6cd8dd9cf46452', '7bf2643e9b79c972']);
      expect(readFileSync(`${page}/page/index.html`, 'utf8')).toContain(
        '<link rel="icon" href="/icon.svg" type="image/svg+xml" />',
      );
    }
  });

  it('show every file of the page that its HTML and its code ask for', () => {
    const served = [...read('panel.mjs').matchAll(/^ {2}\['(\/[^']*)', page\('([^']+)'/gm)];
    expect(served.map(([, , file]) => file).sort()).toEqual(readdirSync(`${folder}/page`).sort());
    const files = readdirSync(`${folder}/page`);
    const inAll = (ending: string, asks: RegExp) =>
      files.filter((file) => file.endsWith(ending)).flatMap((file) => [...read(`page/${file}`).matchAll(asks)]);
    const asked = [
      ...read('page/index.html').matchAll(/(?:src|href)="(\/[^"]+)"/g),
      ...inAll('.js', / from '\.(\/[^']+)'/g),
      // The page is at the root: from there, to go up is to stay.
      ...inAll('.js', / from '\.\.\/\.\.(\/voip-browser-phone\/[^']+)'/g),
      ...inAll('.css', /url\('(\/[^']+)'\)/g),
    ].map(([, path]) => path);
    const ofPhone = (name: string) => `/voip-browser-phone/page/${name}`;
    for (const one of [
      '/panel.js',
      '/phone.js',
      '/saira-latin.woff2',
      ofPhone('sound.js'),
      ofPhone('day-booth-small.webp'),
    ])
      expect(asked).toContain(one);
    const ofBoth = [...read('panel.mjs').matchAll(/^ {2}\['(\/[^']*)', (?:page|ofPhone)\('/gm)].map(([, path]) => path);
    expect(asked.filter((path) => !ofBoth.includes(path))).toEqual([]);
    // The policy of the page refuses them, so they would not work.
    expect(read('page/index.html')).not.toMatch(/<style|style=|\son\w+=|<script(?![^>]* src=)/);
  });
});

describe('the copy of the labels and the notes, as the guide says', () => {
  const [copy, restore] = [...readFileSync('docs/web-panel.md', 'utf8').matchAll(/```bash\n([\s\S]*?)```/g)]
    .map(([, block]) => block)
    .filter((block) => block.includes('export COPY='));
  let root: string;
  const cards = () => readFileSync(join(root, 'panel/data/cards.sqlite'), 'utf8');
  const isRunning = () => readFileSync(join(root, 'state'), 'utf8').trim() === 'up';
  const paste = (block: string) => {
    const { stdout } = spawnSync('sh', ['-c', block], {
      cwd: root,
      env: { PATH: `${root}/bin:${process.env.PATH}`, HOME: root, ROOT: root },
      encoding: 'utf8',
    });
    return stdout;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'panel-copy-'));
    for (const folder of ['bin', 'panel/data']) mkdirSync(join(root, folder), { recursive: true });
    // What it runs in the container, it runs in the folder `panel`. With the panel running, the file is not whole.
    writeFileSync(
      join(root, 'bin/docker'),
      `#!/bin/sh
case "$2" in
  stop) echo down > "$ROOT/state" ;;
  up) echo up > "$ROOT/state" ;;
  run)
    [ "$(cat "$ROOT/state")" = down ] && [ "$3 $4 $5 $6" = '--rm -T --no-deps panel' ] || exit 1
    shift 6; cd "$ROOT/panel" && exec "$@" ;;
esac
`,
    );
    chmodSync(join(root, 'bin/docker'), 0o755);
    writeFileSync(join(root, 'state'), 'up');
    writeFileSync(join(root, 'panel/data/cards.sqlite'), 'the cards of before');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('gives back what there was, and only its owner can read it', () => {
    const [, file] = /^copy good: (.+)$/m.exec(paste(copy));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(isRunning()).toBe(true);

    writeFileSync(join(root, 'panel/data/cards.sqlite'), 'the cards of after');
    writeFileSync(join(root, 'panel/data/cards.sqlite-journal'), 'half of a change');
    expect(paste(restore.replace(/COPY=.*/, `COPY="${file}"`))).toBe('restored\n');
    expect(cards()).toBe('the cards of before');
    // It is of the file that is no longer there: SQLite would put it over this one.
    expect(existsSync(join(root, 'panel/data/cards.sqlite-journal'))).toBe(false);
    expect(isRunning()).toBe(true);
  });

  it('says that there is no copy, and deletes nothing, when something fails', () => {
    expect(paste(restore)).toBe('');
    expect(cards()).toBe('the cards of before');
    expect(isRunning()).toBe(true);

    rmSync(join(root, 'panel/data/cards.sqlite'));
    expect(paste(copy)).toBe('');
    expect(isRunning()).toBe(true);
  });

  it('does not put back a copy that is cut, though it has the name of the file inside', () => {
    writeFileSync(join(root, 'panel/data/cards.sqlite'), randomBytes(200_000));
    const [, file] = /^copy good: (.+)$/m.exec(paste(copy));
    truncateSync(file, 100_000);
    writeFileSync(join(root, 'panel/data/cards.sqlite'), 'the cards of now');
    expect(paste(restore.replace(/COPY=.*/, `COPY="${file}"`))).toBe('');
    expect(cards()).toBe('the cards of now');
    expect(isRunning()).toBe(true);
  });
});
