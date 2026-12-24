import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const { packages }: { packages: Record<string, { version: string }> } = JSON.parse(
  readFileSync('package-lock.json', 'utf8'),
);

/** Every copy of a package that `npm ci` installs. */
const copiesOf = (name: string) =>
  Object.entries(packages).filter(
    ([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`),
  );

const isAtLeast = (version: string, least: string) => version.localeCompare(least, 'en', { numeric: true }) >= 0;

describe('the packages that are installed', () => {
  // The first version without a known security notice. Several are kept there by `overrides` in package.json.
  it.each([
    ['@opentelemetry/core', '2.8.0'],
    ['@aws-sdk/xml-builder', '3.972.31'],
    ['fast-xml-parser', '5.12.1'],
    ['decode-uri-component', '0.5.1'],
    ['esbuild', '0.28.1'],
    ['lodash', '4.18.0'],
    ['effect', '3.22.1'],
    ['mysql2', '3.24.7'],
    ['parse5', '8.1.1'],
    ['js-yaml', '4.3.2'],
    ['es-toolkit', '1.53.1'],
    ['tmp', '0.2.6'],
    ['vitest', '4.1.12'],
    ['@vitest/mocker', '4.1.12'],
  ])('no copy of %s is earlier than %s', (name, least) => {
    const versions = copiesOf(name).map(([, { version }]) => version);

    expect(versions).not.toEqual([]);
    expect(versions.filter((version) => !isAtLeast(version, least))).toEqual([]);
  });

  it('no copy of minimatch is one of those with a notice', () => {
    // The ones before 7 do not have it, and another tool still uses one.
    const affected = ({ version }: { version: string }) => isAtLeast(version, '7.0.0') && !isAtLeast(version, '11.0.8');
    const copies = copiesOf('minimatch').map(([, copy]) => copy);

    expect(copies).not.toEqual([]);
    expect(copies.filter(affected)).toEqual([]);
  });

  it('no page is given to the parser that Baileys would use by itself', () => {
    expect([...copiesOf('link-preview-js'), ...copiesOf('cheerio')]).toEqual([]);
  });

  it('the Chatwoot SDK keeps a copy of axios of its own, with no known security notice', () => {
    const { version } = packages['node_modules/@figuro/chatwoot-sdk/node_modules/axios'];
    expect(version).toMatch(/^0\./);
    expect(isAtLeast(version, '0.36.0')).toBe(true);
    expect(packages['node_modules/axios'].version).toMatch(/^1\./);
  });
});
