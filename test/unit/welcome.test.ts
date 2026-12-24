import express from 'express';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real routes, without the server behind them.
vi.mock('@api/server.module', async () => {
  const { readFileSync } = await import('fs');
  const { anything } = await import('../support/anything');
  const names = [...readFileSync('src/api/server.module.ts', 'utf8').matchAll(/^export const (\w+)/gm)];
  return Object.fromEntries(names.map(([, name]) => [name, anything]));
});
vi.mock('@utils/fetchLatestWaWebVersion', () => ({ fetchLatestWaWebVersion: { known: async () => [2, 3000, 1] } }));

const NOTICE = 'This system uses Evolution API';
let folder: string;
const cleanups: Array<() => unknown> = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'yapyeti-panel-'));
  vi.resetModules();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  rmSync(folder, { recursive: true });
});

function installPanel() {
  mkdirSync(join(folder, 'manager/dist/assets'), { recursive: true });
  writeFileSync(join(folder, 'manager/dist/index.html'), '<title>the panel</title>');
  writeFileSync(join(folder, 'manager/dist/assets/a.js'), 'panel()');
}

/** A server that runs in `folder`. Gives what a GET answers. */
async function serve() {
  vi.spyOn(process, 'cwd').mockReturnValue(folder);
  const { router } = await import('@api/routes/index.router');
  const server = express().use(router).listen(0, '127.0.0.1');
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(url + path, { headers });
    const text = await response.text();
    return { status: response.status, text, json: () => JSON.parse(text.replaceAll(url, '')) };
  };
}

describe('the first page', () => {
  it('tells the product, its version, the one it is compatible with, and that it uses Evolution API', async () => {
    const get = await serve();

    expect((await get('/')).json()).toEqual({
      status: 200,
      message: 'Welcome to YapYeti, it is working!',
      notice: NOTICE,
      version: '3.0.1',
      compatibleWith: 'Evolution API 2.4.0',
      clientName: 'evolution_exchange',
      documentation: '/docs',
      whatsappWebVersion: '2.3000.1',
    });
  }, 60_000);

  it('opens /metrics with a password that has a colon, and only with all of it', async () => {
    vi.stubEnv('PROMETHEUS_METRICS', 'true');
    vi.stubEnv('METRICS_AUTH_REQUIRED', 'true');
    vi.stubEnv('METRICS_USER', 'prometheus');
    vi.stubEnv('METRICS_PASSWORD', 'one:two');
    const get = await serve();
    const as = (credentials: string) => ({ authorization: `Basic ${Buffer.from(credentials).toString('base64')}` });

    expect((await get('/metrics', as('prometheus:one:two'))).status).toBe(200);
    expect((await get('/metrics', as('prometheus:one'))).status).toBe(401);
  }, 60_000);

  it('announces the documentation only when there is one', async () => {
    vi.stubEnv('SERVER_DISABLE_DOCS', 'true');
    const get = await serve();

    expect((await get('/')).json()).not.toHaveProperty('documentation');
    expect((await get('/docs')).status).toBe(404);
  }, 60_000);

  it('the documentation has the name of the product and starts with the notice', async () => {
    const get = await serve();
    const { info } = (await get('/openapi.json')).json();

    expect((await get('/docs')).text).toContain('<title>YapYeti · API reference</title>');
    expect(info.title).toBe('YapYeti');
    expect(info.description.startsWith(`**${NOTICE}.**`)).toBe(true);
  }, 60_000);

  it('the output of the server at start has the notice, whatever LOG_LEVEL is', async () => {
    vi.stubEnv('LOG_LEVEL', 'ERROR');
    const { announce } = await import('@config/product.config');
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    announce();

    expect(print).toHaveBeenCalledWith(`YapYeti v3.0.1. ${NOTICE}.`);
  });
});

describe('the web panel', () => {
  it('is served and announced when its files are there', async () => {
    installPanel();
    const get = await serve();

    expect((await get('/')).json().manager).toBe('/manager');
    expect(await get('/manager/')).toMatchObject({ status: 200, text: '<title>the panel</title>' });
    expect(await get('/manager/login')).toMatchObject({ status: 200, text: '<title>the panel</title>' });
    expect(await get('/assets/a.js')).toMatchObject({ status: 200, text: 'panel()' });
    expect((await get('/assets/..%2findex.html')).status).toBe(403);
  }, 60_000);

  it.each([
    ['no folder', () => undefined],
    ['an empty folder', () => mkdirSync(join(folder, 'manager'))],
  ])(
    'does not exist, nor is announced, with %s',
    async (_case, prepare) => {
      prepare();
      const get = await serve();

      expect((await get('/')).json()).not.toHaveProperty('manager');
      for (const path of ['/manager', '/manager/login', '/assets/a.js']) expect((await get(path)).status).toBe(404);
    },
    60_000,
  );

  it('SERVER_DISABLE_MANAGER turns it off, as before', async () => {
    installPanel();
    vi.stubEnv('SERVER_DISABLE_MANAGER', 'true');
    const get = await serve();

    expect((await get('/')).json()).not.toHaveProperty('manager');
    expect((await get('/manager/')).status).toBe(404);
  }, 60_000);
});
