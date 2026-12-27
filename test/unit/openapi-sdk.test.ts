import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { format, resolveConfig } from 'prettier';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { generate, type Method, methodsOf } from '../../sdk/typescript/generate';
import { YapYeti } from '../../sdk/typescript/src';
import { routes } from '../../sdk/typescript/src/generated';
import type { Route } from '../../sdk/typescript/src/request';
import type { Document, Operation } from '../../src/api/openapi/document';

// The client of sdk/typescript against the description of the API: its types and its methods come from there.

// The real routers, without the server behind them.
vi.mock('@api/server.module', async () => {
  const { readFileSync } = await import('fs');
  const { anything } = await import('../support/anything');
  const names = [...readFileSync('src/api/server.module.ts', 'utf8').matchAll(/^export const (\w+)/gm)];
  return Object.fromEntries(names.map(([, name]) => [name, anything]));
});
vi.mock('@utils/fetchLatestWaWebVersion', () => ({ fetchLatestWaWebVersion: { known: async () => [2, 3000, 1] } }));

const GENERATED = resolve('sdk/typescript/src/generated.ts');
const folder = mkdtempSync(join(tmpdir(), 'yapyeti-sdk-types-'));

let document: Document;
let methods: Method[];
let events: string[];

const exampleOfQuery = ({ parameters }: Operation) =>
  Object.fromEntries(
    parameters
      .filter((one: { in: string; example: unknown }) => one.in === 'query' && one.example !== undefined)
      .map((one: { name: string; example: unknown }) => [one.name, String(one.example)]),
  );

beforeAll(async () => {
  // Only registered with it.
  vi.stubEnv('PROMETHEUS_METRICS', 'true');
  const { router } = await import('@api/routes/index.router');
  const { listRoutes } = await import('@api/openapi/route-list');
  const { buildDocument } = await import('@api/openapi/document');
  const { EventController } = await import('@api/integrations/event/event.controller');
  const { Events } = await import('@api/types/wa.types');
  document = buildDocument(listRoutes(router), 'some-product');
  methods = methodsOf(document);
  events = EventController.events.map((name) => Events[name as keyof typeof Events]);
}, 60_000);

afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('the client of sdk/typescript', () => {
  it('is up to date with the API: if you changed the API, run `npm run sdk:generate`', async () => {
    const options = { ...(await resolveConfig(GENERATED)), parser: 'typescript' };
    await expect(await format(generate(document, events), options)).toMatchFileSnapshot(GENERATED);
  });

  it('has one method for each route of the API', () => {
    const documented = Object.entries(document.paths).flatMap(([path, operations]) =>
      Object.keys(operations).map((method) => `${method.toUpperCase()} ${path}`),
    );
    const client = Object.values(routes).flatMap((area) => Object.values<Route>(area).map(({ route }) => route));

    expect(client.length).toBeGreaterThan(200);
    expect(client.sort()).toEqual(documented.sort());
  });

  it('asks for a name when two routes would have the same method', () => {
    const operation = { summary: '', responses: {}, parameters: [] };
    const twice = { ...document, paths: { '/chat/new/{instanceName}': { get: operation, post: operation } } };
    expect(() => methodsOf(twice)).toThrow('are both chats.new: give them names');
  });

  it('sends the example of each route as the documentation says', async () => {
    const seen: Record<string, unknown> = {};
    let current = '';
    const yapyeti = new YapYeti({
      url: 'https://example.com/prefix/',
      apiKey: 'some-key',
      fetch: async (url, init) => {
        const { origin, pathname, searchParams } = new URL(String(url));
        const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
        expect(origin, current).toBe('https://example.com');
        seen[current] = { method: init?.method, pathname, query: Object.fromEntries(searchParams), body };
        return new Response('null');
      },
    }) as unknown as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;

    const expected: Record<string, unknown> = {};
    for (const { area, name, route, ids, operation } of methods) {
      current = route;
      const [method, path] = route.split(' ');
      const query = exampleOfQuery(operation);
      const example = operation.requestBody?.content['application/json'].example;
      const values = Object.fromEntries(ids.map((id) => [id, `${id} ñ?#%`]));
      expected[route] = {
        method,
        pathname: `/prefix${path.replace(/{(\w+)}/g, (_, id) => encodeURIComponent(values[id]))}`,
        query,
        body: operation.requestBody && example,
      };

      const { instanceName, ...others } = values;
      const names = [...(instanceName ? [instanceName] : []), ...Object.values(others)];
      const takesData = operation.requestBody || operation.parameters.some((one: { in: string }) => one.in === 'query');
      await yapyeti[area][name](...names, ...(takesData ? [{ ...example, ...query }] : []));
    }
    expect(seen).toEqual(expected);
  });

  it('has types that accept the examples of the documentation, and refuse something else', () => {
    const typeName = ({ area, name }: Method) => [area, name].map((word) => word[0].toUpperCase() + word.slice(1)).join('');
    const examples = methods.flatMap((method) => {
      const { route, operation } = method;
      const example = operation.requestBody?.content['application/json'].example;
      if (!example) return [];
      return [`// ${route}\nexport const d${methods.indexOf(method)}: api.${typeName(method)}Data = ${JSON.stringify(example)};`];
    });
    expect(examples.length).toBeGreaterThan(100);
    const wrong = [
      `// @ts-expect-error it has no text\nexport const a: api.MessagesSendTextData = { number: '15550100001' };`,
      `// @ts-expect-error the text is a text\nexport const b: api.MessagesSendTextData = { number: '15550100001', text: 1 };`,
      `// @ts-expect-error there is no such field\nexport const c: api.MessagesSendTextData = { number: '1', text: '', txet: '' };`,
      `// @ts-expect-error there is no such kind\nexport const d: api.CallsTransferData['target'] = { type: 'fax', number: '1' };`,
      `// @ts-expect-error an answer can lack any field\nexport const e = (sent: api.MessagesSendTextAnswer): string => sent.key.id;`,
      `// @ts-expect-error or have it as null\nexport const f = (sent: api.MessagesSendTextAnswer): string | undefined => sent.messageType;`,
      `// @ts-expect-error there may be no webhook\nexport const g = (webhook: api.EventsFindWebhookAnswer) => webhook.url;`,
    ];
    const file = join(folder, 'examples.mts');
    writeFileSync(file, [`import type * as api from ${JSON.stringify(GENERATED.replace(/ts$/, 'js'))};`, ...examples, ...wrong].join('\n'));
    const project = { extends: resolve('sdk/typescript/tsconfig.json'), compilerOptions: { noEmit: true, rootDir: '/' }, include: [file, resolve('sdk/typescript/src')] };
    writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify(project));

    const { status, stdout } = spawnSync('node_modules/.bin/tsc', ['-p', folder], { encoding: 'utf8' });
    expect(stdout).toBe('');
    expect(status).toBe(0);
  });

  it('only repeats what changes nothing', () => {
    const all = Object.values(routes).flatMap((area) => Object.values<Route>(area));
    const repeated = all.filter(({ reads }) => reads).map(({ route }) => route);
    expect(repeated.length).toBeGreaterThan(50);

    const changes = /send|place|offer|accept|create|set\b|update|delete|connect\b|sync|join\b|follow|publish|start|restart|OnDemand/i;
    expect(repeated.filter((route) => changes.test(route.replace(/connectionState|sendLimits/, '')))).toEqual([]);
    expect(repeated.filter((route) => !route.startsWith('GET ')).sort()).toEqual([
      'POST /chat/findChannels/{instanceName}',
      'POST /chat/findChats/{instanceName}',
      'POST /chat/findContacts/{instanceName}',
      'POST /chat/findMessages/{instanceName}',
      'POST /chat/findStatusMessage/{instanceName}',
      'POST /voip/history/{instanceName}',
      'POST /voip/recording/{instanceName}',
      'POST /voip/status/{instanceName}',
    ]);
    // They change something although they are GET, or are not worth it.
    const once = all.filter(({ route, reads }) => route.startsWith('GET ') && !reads).map(({ route }) => route);
    expect(once.sort()).toEqual([
      'GET /baileys/generateMessageID/{instanceName}',
      'GET /group/acceptInviteCode/{instanceName}',
      'GET /instance/connect/{instanceName}',
      'GET /label/syncLabels/{instanceName}',
      'GET /webhook/evohub',
      'GET /webhook/meta',
    ]);
  });
});
