import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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

  it('show every file of the page that its HTML and its code ask for', () => {
    const served = [...read('panel.mjs').matchAll(/^ {2}\['(\/[^']*)', page\('([^']+)'/gm)];
    const paths = served.map(([, path]) => path);
    expect(served.map(([, , file]) => file).sort()).toEqual(readdirSync(`${folder}/page`).sort());
    const asked = [
      ...read('page/index.html').matchAll(/(?:src|href)="(\/[^"]+)"/g),
      ...read('page/panel.js').matchAll(/from '\.(\/[^']+)'/g),
    ];
    expect(asked.length).toBeGreaterThan(2);
    for (const [, path] of asked) expect(paths).toContain(path);
    // The policy of the page refuses them, so they would not work.
    expect(read('page/index.html')).not.toMatch(/<style|style=|\son\w+=|<script(?![^>]* src=)/);
  });
});
