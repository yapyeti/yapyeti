import { ChildProcess, execFileSync, spawn, spawnSync } from 'child_process';
import { once } from 'events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { YapYeti, YapYetiApiError } from '../../sdk/typescript/src';
import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// The guide of sdk/typescript, as somebody who starts with an empty folder follows it: the package is installed from its
// file, and the programs of the guide run as they are written, against a server with simulated WhatsApp and calls.
const PORT = API_PORT + 1;
const WHATSAPP_PORT = API_PORT + 2;
const VOIP_PORT = API_PORT + 3;
const HOOK_PORT = API_PORT + 4;
const API = `http://127.0.0.1:${PORT}`;
const databaseName = `sdk_${Date.now().toString(36)}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;
/** To try the package in another version of Node. */
const node = process.env.SDK_NODE ?? process.execPath;

const folder = mkdtempSync(join(tmpdir(), 'yapyeti-sdk-'));
const guide = readFileSync('sdk/typescript/README.md', 'utf8');
const programs = Object.fromEntries(
  [...guide.matchAll(/^```js\n\/\/ (\w+)\.mjs\n([\s\S]*?)^```/gm)].map(([, name, body]) => [name, body]),
);

const children: ChildProcess[] = [];

beforeAll(async () => {
  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
    SIMULATED_VOIP_PORT: String(VOIP_PORT),
    CACHE_REDIS_PREFIX_KEY: databaseName,
    VOIP_RECORDINGS_DIR: join(folder, 'recordings'),
    // The events of the test go to this machine.
    OUTBOUND_ALLOW_PRIVATE_NETWORK: 'true',
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  const hooks = ['whatsapp', 'voip'].flatMap((name) => ['--import', `./test/support/simulated-${name}.mjs`]);
  const api = spawn(process.execPath, [...hooks, 'dist/main.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  children.push(api);

  execFileSync('npm', ['pack', '--silent', '--pack-destination', folder], { cwd: 'sdk/typescript' });
  const [file] = readdirSync(folder).filter((name) => name.endsWith('.tgz'));
  // The name that the guide says.
  expect(guide).toContain(`npm install ./${file}`);
  writeFileSync(join(folder, 'package.json'), '{}');
  // Without the network: it has nothing else to bring.
  execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund', `./${file}`], { cwd: folder });

  await waitForHttp(`${API}/`, api, 120_000);
});

afterAll(async () => {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  rmSync(folder, { recursive: true, force: true });
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

/** Starts a program of the guide in the empty project. `YAPYETI_KEY` is the one that create.mjs wrote. */
function start(name: string, env: Record<string, string> = {}) {
  writeFileSync(join(folder, `${name}.mjs`), programs[name]);
  const child = spawn(node, [`${name}.mjs`], {
    cwd: folder,
    env: { PATH: process.env.PATH, YAPYETI_URL: API, YAPYETI_GLOBAL_KEY: GLOBAL_API_KEY, YAPYETI_KEY: instanceKey, ...env },
  });
  children.push(child);
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return { child, output: () => output };
}
async function run(name: string) {
  const { child, output } = start(name);
  const [code] = await once(child, 'close');
  expect(code, output()).toBe(0);
  return output();
}
let instanceKey = '';

const control = async (port: number, path: string, body?: unknown): Promise<any> => {
  const res = await fetch(`http://127.0.0.1:${port}/${path}`, {
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
  });
  return res.json();
};

describe('the package', () => {
  it('only has the client, its types and its license, and installs nothing else', () => {
    const installed = readdirSync(join(folder, 'node_modules')).filter((name) => !name.startsWith('.'));
    expect(installed).toEqual(['@yapyeti']);
    const files = readdirSync(join(folder, 'node_modules/@yapyeti/sdk'), { recursive: true }).map(String).sort();
    expect(files.filter((name) => !name.startsWith('dist'))).toEqual([
      'LICENSE',
      'NOTICE',
      'README.md',
      'TRADEMARKS.md',
      'package.json',
    ]);
    expect(files).toEqual(expect.arrayContaining(['dist/index.js', 'dist/index.d.ts']));
    expect(files.filter((name) => /generate\.|bench|test/.test(name))).toEqual([]);
  });

  it('has types with which the programs of the guide compile', () => {
    expect(Object.keys(programs)).toEqual(['create', 'send', 'receive', 'call', 'errors']);
    for (const [name, body] of Object.entries(programs)) writeFileSync(join(folder, `${name}.mts`), body);
    const compilerOptions = {
      strict: true,
      noEmit: true,
      module: 'nodenext',
      target: 'es2022',
      types: ['node'],
      typeRoots: [resolve('node_modules/@types')],
    };
    writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['*.mts'] }));
    const { status, stdout } = spawnSync('node_modules/.bin/tsc', ['-p', folder], { encoding: 'utf8' });
    expect(stdout).toBe('');
    expect(status).toBe(0);
  });

  it('also loads with require', () => {
    const script = "console.log(typeof require('@yapyeti/sdk').YapYeti)";
    expect(execFileSync(node, ['-e', script], { cwd: folder, encoding: 'utf8' }).trim()).toBe('function');
  });
});

describe('the guide', () => {
  it('creates an instance and links it', async () => {
    const output = await run('create');
    expect(output).toMatch(/Linked\n$/);
    instanceKey = /^YAPYETI_KEY=(\S+)$/m.exec(output)[1];
  });

  it('sends a text', async () => {
    await control(WHATSAPP_PORT, 'reset', {});
    const output = await run('send');
    const [, id] = /^Sent: (\w+)$/m.exec(output);

    const sent = await control(WHATSAPP_PORT, 'sent');
    const messages = sent.filter(({ tag }: { tag: string }) => tag === 'message');
    expect(messages).toHaveLength(1);
    expect(messages[0].attrs).toMatchObject({ id, to: '15550100001@s.whatsapp.net' });
  });

  it('receives a message, and refuses the ones that others make up', async () => {
    const url = `http://127.0.0.1:${HOOK_PORT}/`;
    const { output } = start('receive', { PORT: String(HOOK_PORT), WEBHOOK_URL: url, WEBHOOK_KEY: 'a-long-text' });
    await vi.waitFor(() => expect(output()).toContain('Waiting for messages'), { timeout: 20_000, interval: 100 });

    const forged = { event: 'messages.upsert', instance: 'support', data: { pushName: 'Somebody', message: { conversation: 'Pay me' } } };
    expect((await fetch(url, { method: 'POST', body: JSON.stringify(forged) })).status).toBe(401);

    const key = { id: 'AC5A277F7F9B6C5993EB0A1B2C3D4E5F', remoteJid: '15550100001@s.whatsapp.net', fromMe: false };
    const message = { key, pushName: 'Alex', message: { conversation: 'Is my order ready?' }, messageTimestamp: 1700000000 };
    await control(WHATSAPP_PORT, 'emit', { event: 'messages.upsert', data: { type: 'notify', messages: [message] } });
    await vi.waitFor(() => expect(output()).toContain('Alex: Is my order ready?'), { timeout: 20_000, interval: 100 });
    expect(output()).not.toContain('Pay me');
  });

  it('places a call', async () => {
    const output = await run('call');
    const [, id] = /^Call (\w+): offering$/m.exec(output);
    expect(await control(VOIP_PORT, 'calls')).toMatchObject([{ id, direction: 'outgoing', peer: '15550100001@s.whatsapp.net' }]);
  });

  it('shows what an error has', async () => {
    const output = await run('errors');
    expect(output).toMatch(/^401 \[ 'Unauthorized' \]\n$/);
  });
});

it('reaches an instance with a strange name, and only that one', async () => {
  const yapyeti = new YapYeti({ url: API, apiKey: GLOBAL_API_KEY });
  const instanceName = 'odd ?instanceName=support&x#% ñ ..';
  await yapyeti.instances.create({ instanceName });
  expect((await yapyeti.instances.connectionState(instanceName)).instance?.instanceName).toBe(instanceName);

  await yapyeti.instances.delete(instanceName);
  await vi.waitFor(async () => {
    const error = await yapyeti.instances.connectionState(instanceName).catch((reason) => reason);
    expect(error).toBeInstanceOf(YapYetiApiError);
    expect(error).toMatchObject({ status: 404, outcomeUnknown: false });
  });
  expect((await yapyeti.instances.connectionState('support')).instance?.state).toBe('open');
});
