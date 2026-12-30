import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PROGRAMS = ['docker', 'git', 'curl', 'sleep', 'apk', 'adduser', 'addgroup', 'chown', 'su', 'abuild'];

describe('the source archive of an image', () => {
  let dir: string;
  const write = (file: string, content: string) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  const asked = () => readFileSync(join(dir, 'asked'), 'utf8').split('\n');
  const collect = (env: Record<string, string> = {}) =>
    spawnSync('bash', [resolve('Docker/image/sources.sh'), 'yapyeti:check', join(dir, 'sources.tar')], {
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE: dir, ...env },
      encoding: 'utf8',
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sources-'));
    for (const program of PROGRAMS) {
      write(`bin/${program}`, readFileSync('test/support/fake-downloads.sh', 'utf8'));
      chmodSync(join(dir, 'bin', program), 0o755);
    }
    write('installed', 'L:GPL-2.0-only\no:busybox\nc:aaa111\n\nL:MIT\no:zlib\nc:bbb222\n\n');
    write('alpine-release', '3.24.2\n');
    write('licenses/ffmpeg/configure.txt', 'built from https://ffmpeg.org/releases/ffmpeg-1.0.tar.xz\n');
    write('licenses/texts/libvips/rsvg-crates.txt', 'crate cssparser 1.0.0 MPL-2.0\ncrate other 2.0.0 MIT\n');
    write('img/sharp-libvips-linuxmusl-x64/package.json', '{\n  "version": "1.2.0",\n  "os": []\n}\n');
    write(
      'img/sharp-libvips-linuxmusl-x64/versions.json',
      '{\n  "vips": "8.1.0",\n  "glib": "2.80.1",\n  "cairo": "1.18.0"\n}\n',
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // It answers 418 to who asks from GitHub Actions, where the image is published.
  it('does not name the Git server of Alpine', () => {
    expect(readFileSync('Docker/image/sources.sh', 'utf8')).not.toContain('gitlab.alpinelinux.org');
  });

  it('takes the recipes from the copy on GitHub, and what they download from the files of Alpine', () => {
    const run = collect();

    expect(run.status).toBe(0);
    expect(existsSync(join(dir, 'sources.tar'))).toBe(true);
    expect(asked()).toContain(`git -C ${dir}/aports remote add origin https://github.com/alpinelinux/aports.git`);
    expect(asked()).toContain('abuild takes them from https://distfiles.alpinelinux.org/distfiles/v3.24');
    expect(asked().filter((line) => line.startsWith('abuild fetch'))).toHaveLength(1);
  });

  // One subpackage can be left at an older build than the others of its origin.
  it('keeps the sources of an origin that is inside in two versions', () => {
    write('installed', 'L:GPL-2.0-only\no:busybox\nc:aaa111\n\nL:GPL-2.0-only\no:busybox\nc:ccc333\n\n');

    expect(collect().status).toBe(0);

    const { stdout } = spawnSync('tar', ['-tf', join(dir, 'sources.tar')], { encoding: 'utf8' });
    for (const commit of ['aaa111', 'ccc333'])
      expect(stdout).toContain(`sources/alpine/busybox/${commit}/distfiles/source.tar\n`);
  });

  it.each([
    ['docker pull', 'the alpine:3.24 image'],
    ['apk add', 'git and abuild, from the packages of Alpine'],
    ['fetch -q --depth 1', 'the recipe of busybox at aaa111'],
    ['checkout -q aaa111', 'the files of the recipe of busybox'],
    ['abuild fetch', 'the sources of busybox'],
    ['ffmpeg.org', 'ffmpeg.tar.xz from https://ffmpeg.org/releases/ffmpeg-1.0.tar.xz'],
    ['sources/glib/', 'glib.tar.xz from https://download.gnome.org/sources/glib/2.80/glib-2.80.1.tar.xz'],
    ['cairographics.org', 'cairo.tar.xz from https://cairographics.org/releases/cairo-1.18.0.tar.xz'],
    [
      'static.crates.io',
      'crate-cssparser-1.0.0.tar.gz from https://static.crates.io/crates/cssparser/cssparser-1.0.0.crate',
    ],
    ['git clone', 'the decoder that carries mpg123'],
    ['submodule update', 'mpg123, the submodule of its decoder'],
  ])('when %s fails, tries three times and stops without an archive, naming it', (failing, name) => {
    const run = collect({ FAIL: failing });

    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(`could not download ${name}\n`);
    expect(asked().filter((line) => line.includes(failing))).toHaveLength(3);
    expect(existsSync(join(dir, 'sources.tar'))).toBe(false);
  });

  it.each(['cairographics.org', 'abuild fetch'])('goes on when %s fails twice and then answers', (failing) => {
    const run = collect({ FAIL: failing, TIMES: '2' });

    expect(run.status).toBe(0);
    expect(existsSync(join(dir, 'sources.tar'))).toBe(true);
    // A file that failed its sum would stay, renamed, and go into the archive.
    expect(asked()).not.toContain('a file of the last try is left');
  });
});
