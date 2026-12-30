import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The licences that have been looked at, and that the published image complies with. A new one stops here until somebody
// reads it: an image cannot be taken back from who downloaded it.
const PERMISSIVE = [
  'MIT',
  'Apache-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BlueOak-1.0.0',
  '0BSD',
  'Unlicense',
  'MIT and ISC',
  '(MIT AND Zlib)',
  '(AFL-2.1 OR BSD-3-Clause)',
];
/** Asks for its source too: Docker/image/SOURCES.md says where it is. */
const COPYLEFT: Record<string, RegExp> = {
  '@img/sharp-libvips-': /^LGPL-3\.0-or-later$/,
  '@img/sharp-wasm32': /LGPL/,
  '@img/sharp-win32-': /LGPL/,
  mariadb: /^LGPL-2\.1-or-later$/,
  // Not in the published image, which goes without the calls.
  'node-datachannel': /^MPL 2\.0$/,
  '@node-datachannel/': /^MPL 2\.0$/,
  // Taken out of the image: it comes with Prisma Studio.
  elkjs: /^EPL-2\.0$/,
  // LGPL, although its package says nothing or says MIT.
  'codec-parser': /LGPL/,
};
// package.json of these says nothing, and their LICENSE file is MIT or Apache.
const UNSAID = ['busboy', 'exif-parser', 'qrcode-terminal', 'streamsearch', 'xmlhttprequest-ssl'];

const packages = Object.entries<any>(JSON.parse(readFileSync('package-lock.json', 'utf8')).packages)
  .filter(([path, entry]) => path && !entry.dev)
  .map(([path, entry]) => ({ name: path.replace(/^.*node_modules\//, ''), licence: entry.license ?? 'unsaid' }));

describe('the licences of what goes in the image', () => {
  it('are all ones that have been read', () => {
    const unread = packages.filter(({ name, licence }) => {
      if (PERMISSIVE.includes(licence)) return false;
      if (licence === 'unsaid') return !UNSAID.includes(name);
      return !Object.entries(COPYLEFT).some(([prefix, expected]) => name.startsWith(prefix) && expected.test(licence));
    });

    expect(unread).toEqual([]);
  });

  it('say where the source is of each copyleft one that stays in the image', () => {
    const sources = readFileSync('Docker/image/SOURCES.md', 'utf8');

    for (const name of ['@img/sharp-libvips', 'mariadb', 'codec-parser', 'mpg123', 'FFmpeg', 'Alpine'])
      expect(sources).toContain(name);
  });
});

describe('the licence texts that the image keeps for what brings none', () => {
  const kept: Record<string, string[]> = JSON.parse(readFileSync('Docker/image/npm-texts.json', 'utf8'));
  const locked = Object.entries<any>(JSON.parse(readFileSync('package-lock.json', 'utf8')).packages);

  it('are all there', () => {
    const missing = Object.values(kept)
      .flat()
      .filter((file) => !existsSync(join('Docker/image/licenses', file)));

    expect(missing).toEqual([]);
  });

  it('cover every package that is installed here and goes in the image', () => {
    const target = mkdtempSync(join(tmpdir(), 'notices-'));
    execFileSync('node', ['Docker/image/notices.mjs', 'node_modules', join(target, 'npm.md')]);
    const sections = readFileSync(join(target, 'npm.md'), 'utf8').split('\n## ');
    rmSync(target, { recursive: true, force: true });
    // The image goes without node-datachannel, which whoever wants calls downloads.
    const inImage = new Set(
      locked
        .filter(([path, entry]) => path && !entry.dev && !path.includes('node-datachannel'))
        .map(([path, entry]) => `${path.replace(/^.*node_modules\//, '')}@${entry.version}`),
    );
    const bare = sections
      .filter((section) => section.includes('\nNo licence text found for this package.'))
      .map((section) => section.split('\n')[0])
      .filter((id) => inImage.has(id));

    expect(sections.length).toBeGreaterThan(inImage.size / 2);
    expect(bare).toEqual([]);
  });

  it('cover every library inside the libvips that is installed here', () => {
    const platform = readdirSync('node_modules/@img').find((name) => name.startsWith('sharp-libvips-'));
    const versions = JSON.parse(readFileSync(`node_modules/@img/${platform}/versions.json`, 'utf8'));

    for (const name of Object.keys(versions))
      expect(existsSync(`Docker/image/licenses/libvips/${name}.txt`)).toBe(true);
    // The list of crates is of one librsvg: with another one it has to be made again.
    expect(readFileSync('Docker/image/licenses/libvips/rsvg-crates.txt', 'utf8')).toContain(
      `librsvg ${versions.rsvg} is`,
    );
  });
});

describe('the publication of an image', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'check-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, content: string) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  const line = (name: string, licence: string, origin: string) =>
    `${name} 1.0-r0 | ${licence} | source: https://git.alpinelinux.org/aports, ${origin}, commit abc\n`;

  it.each([
    ['everything has its text', {}, 0],
    [
      'an npm package has none',
      { 'licenses/npm.md': '## one@1.0.0\nLicence: MIT\nNo licence text found for this package.' },
      1,
    ],
    ['an Alpine package has none', { 'licenses/alpine.txt': line('new', 'BSD-3-Clause', 'newlib') }, 1],
    [
      'a library of libvips has none',
      { 'node_modules/@img/sharp-libvips-linuxmusl-x64/versions.json': '{\n  "new": "1"\n}' },
      1,
    ],
  ])('when %s, it ends with %s', (_, changed, status) => {
    const files = {
      'licenses/npm.md': '## one@1.0.0\nLicence: MIT\n\nthe text',
      'licenses/alpine.txt': line('busybox', 'GPL-2.0-only', 'busybox') + line('musl', 'MIT', 'musl'),
      'licenses/texts/alpine/musl.txt': 'the text',
      'licenses/texts/libvips/vips.txt': 'the text',
      'node_modules/@img/sharp-libvips-linuxmusl-x64/versions.json': '{\n  "vips": "1"\n}',
      ...changed,
    };
    for (const [file, content] of Object.entries(files)) write(file, content);
    const run = spawnSync('sh', [resolve('Docker/image/check-texts.sh')], { cwd: dir, encoding: 'utf8' });

    expect(run.status).toBe(status);
  });
});

describe('the files of an image', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'image-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, content: string) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), content);
  };

  it('list every npm package with its licence and the texts that it brings, also the nested and scoped ones', () => {
    write('modules/one/package.json', JSON.stringify({ name: 'one', version: '1.0.0', license: 'MIT' }));
    write('modules/one/LICENSE', 'Copyright (c) of one');
    write('modules/one/node_modules/@scope/two/package.json', JSON.stringify({ name: '@scope/two', version: '2.0.0' }));
    write('modules/one/node_modules/@scope/two/NOTICE.md', 'Notice of two');
    write('modules/one/LICENSES/inside/LICENSE', 'Copyright (c) of what one carries');
    write('modules/remeda/package.json', JSON.stringify({ name: 'remeda', version: '3.0.0', license: 'MIT' }));
    write('modules/@redis/x/package.json', JSON.stringify({ name: '@redis/x', version: '4.0.0', license: 'MIT' }));
    write('modules/bare/package.json', JSON.stringify({ name: 'bare', version: '5.0.0', license: 'MIT' }));
    execFileSync('node', ['Docker/image/notices.mjs', join(dir, 'modules'), join(dir, 'npm.md')]);
    const written = readFileSync(join(dir, 'npm.md'), 'utf8');

    expect(written).toContain('# npm packages in this image (5)');
    expect(written).toContain('## one@1.0.0\nLicence: MIT\n');
    expect(written).toContain('Copyright (c) of one');
    expect(written).toContain('## @scope/two@2.0.0\nLicence: not said in package.json');
    expect(written).toContain('Notice of two');
    expect(written).toContain('Copyright (c) of what one carries');
    // The ones that bring no file get the text that is kept for them, or the mark that stops the publication.
    expect(written).toContain(
      '## remeda@3.0.0\nLicence: MIT\nSource: https://www.npmjs.com/package/remeda/v/3.0.0\nLicence text: texts/npm/remeda.txt',
    );
    expect(written).toContain('/v/4.0.0\nLicence text: texts/npm/node-redis.txt');
    expect(written).toContain('/v/5.0.0\nNo licence text found for this package.');
    expect(written.match(/No licence text found/g)).toHaveLength(2);
  });

  // The client of the database is inside the image: with another one it would migrate and fail at the first query.
  it.each([
    ['postgresql', 'mysql', false],
    ['mysql', 'postgresql', false],
    ['postgresql', 'postgresql', true],
    ['postgresql', 'psql_bouncer', true],
  ])('built for %s, with DATABASE_PROVIDER=%s it starts: %s', (built, provider, starts) => {
    write('bin/prisma', '#!/bin/sh\necho migrated\n');
    chmodSync(join(dir, 'bin/prisma'), 0o755);
    const run = spawnSync('bash', ['-c', '. ./Docker/scripts/deploy_database.sh'], {
      cwd: resolve('.'),
      env: {
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        DOCKER_ENV: 'true',
        DATABASE_PROVIDER: provider,
        DATABASE_CLIENT_OF_IMAGE: built,
      },
      encoding: 'utf8',
    });

    expect(run.status).toBe(starts ? 0 : 1);
    expect(run.stdout.includes('migrated')).toBe(starts);
    if (!starts) expect(run.stdout).toContain(`this image is built for ${built}, and DATABASE_PROVIDER is ${provider}`);
  });
});
