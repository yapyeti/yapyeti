import { Validator as OpenApiValidator } from '@seriousme/openapi-schema-validator';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import express, { Router } from 'express';
import { existsSync } from 'fs';
import type { JSONSchema7 } from 'json-schema';
import { validate } from 'jsonschema';
import type { AddressInfo } from 'net';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Description } from '../../src/api/openapi/description';
import type { Document } from '../../src/api/openapi/document';
import type { LiveRoute } from '../../src/api/openapi/route-list';

// The real routers, without the server behind them.
vi.mock('@api/server.module', async () => {
  const { readFileSync } = await import('fs');
  const { anything } = await import('../support/anything');
  const names = [...readFileSync('src/api/server.module.ts', 'utf8').matchAll(/^export const (\w+)/gm)];
  return Object.fromEntries(names.map(([, name]) => [name, anything]));
});
vi.mock('@utils/fetchLatestWaWebVersion', () => ({ fetchLatestWaWebVersion: { known: async () => [2, 3000, 1] } }));

const ajv = new Ajv2020({ strict: false });
addFormats(ajv);

const TITLE = 'some-product';

/** Routes whose answer has no example on the page, and why. */
const withoutExample: [RegExp, string][] = [
  [/^GET \/metrics$|^GET \/webhook\/(meta|evohub)$|^POST \/webhook\/(meta|evohub)$|chatwoot\/webhook/, 'is plain text'],
  [/^GET \/$|verify-creds/, 'tells the version or the settings of the server'],
  [/ \/(evohub|template|s3)\/| \/typebot\/start|openai\/(getModels|creds)/, 'is what another service gives'],
  [/ \/(rabbitmq|nats|sqs|kafka|pusher|proxy)\/|fetchSessions/, 'is empty until its service is used'],
  [/ \/baileys\//, 'is what the library gives'],
  [/instance\/restart/, 'depends on the state of the connection'],
  [/send(Template|Ptv|WhatsAppAudio|Product)\//, 'has the shape of the one of sendText'],
];

/** Routes that answer 400 whatever they are given. The integration test has to call them. */
const alwaysRefused = [
  'POST /community/updateMemberAddMode/:instanceName',
  'POST /community/updateJoinApproval/:instanceName',
];

let routes: LiveRoute[];
let document: Document;
let described: Record<string, Description>;
let pages: string[];
let openapi: typeof import('../../src/api/openapi/document');

const loadRouter = async () => (await import('@api/routes/index.router')).router;
const nameOf = ({ method, path }: LiveRoute) => `${method} ${path}`;
const operationOf = ({ method, path }: LiveRoute) =>
  document.paths[path.replace(/:(\w+)/g, '{$1}')][method.toLowerCase()];

beforeAll(async () => {
  // Only registered with it.
  vi.stubEnv('PROMETHEUS_METRICS', 'true');
  // The one of the example, as in the server that it describes.
  vi.stubEnv('WA_BUSINESS_TOKEN_WEBHOOK', 'token-of-the-server');
  vi.stubEnv('EVOLUTION_HUB_TOKEN_WEBHOOK', 'token-of-the-server');
  // The first one, as in the server: its imports go round in circles, and starting elsewhere breaks them.
  const router = await loadRouter();
  openapi = await import('@api/openapi/document');
  const { listRoutes } = await import('@api/openapi/route-list');
  const { areas } = await import('@api/openapi/areas');
  const all = listRoutes(router);
  routes = openapi.apiRoutes(all);
  pages = all.filter((route) => !routes.includes(route)).map(nameOf);
  document = openapi.buildDocument(all, TITLE);
  described = Object.assign({}, ...areas.map((area) => area.routes));
}, 60_000);

describe('the routes of the documentation', () => {
  it('describes every route of the server: add yours to its area in src/api/openapi/areas', () => {
    expect(routes.length).toBeGreaterThan(200);
    expect(routes.map(nameOf).filter((name) => !described[name])).toEqual([]);
  });

  it('describes no route that the server does not have', () => {
    const live = new Set(routes.map(nameOf));
    expect(Object.keys(described).filter((name) => !live.has(name))).toEqual([]);
  });

  it('knows the full path of every route', () => {
    expect(routes.filter(({ path }) => path.includes('unknown'))).toEqual([]);
  });

  it('still shows a route that nobody described', () => {
    const route: LiveRoute = { method: 'POST', path: '/brand/new/:instanceName', access: 'instance', handlers: [] };
    const { paths, tags } = openapi.buildDocument([route], TITLE);
    const operation = paths['/brand/new/{instanceName}'].post;

    expect(operation.summary).toBe('Not described yet');
    expect(operation.security).toEqual([{ instanceKey: [] }, { globalKey: [] }]);
    expect(tags.map(({ name }) => name)).toEqual(operation.tags);
  });

  it('only leaves out the pages and their files', () => {
    // The panel is optional.
    const panel = existsSync('manager/dist/index.html') ? ['GET /assets/*splat', 'GET /manager/{*splat}'] : [];
    expect(pages.sort()).toEqual([
      'GET /docs',
      'GET /docs/page.css',
      'GET /docs/page.js',
      'GET /docs/swagger-ui-bundle.js',
      'GET /docs/swagger-ui.css',
      'GET /openapi.json',
      ...panel,
    ].sort());
  });

  it('does not take a route for something else when it is written in another way', async () => {
    const { listRoutes, recordMounts } = await import('@api/openapi/route-list');
    const { authGuard } = await import('@api/guards/auth.guard');
    const stop = recordMounts();
    const inner = Router().get('/one', (_req, res) => res.end());
    const outer = Router().use(['/a', '/b'], inner).use('/c', inner).use(inner);
    stop();
    outer.all('/every', authGuard.globalApikey, (_req, res) => res.end());

    const found = listRoutes(outer);
    expect(found.map(({ path }) => path)).toEqual(['/(unknown)/one', '/c/one', '/one', '/every']);
    expect(found[3].access).toBe('global');
  });

  it('describes a route in one place only', async () => {
    const { areas } = await import('@api/openapi/areas');
    const names = areas.flatMap((area) => Object.keys(area.routes));
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });
});

describe('what a route takes', () => {
  it('uses the schema that the route gives to its validator, and the status that it answers', async () => {
    const { dryRun } = await import('../support/dry-run');
    const { instanceSchema } = await import('@validate/validate.schema');
    // Routes without data of their own pass this one, or an empty one.
    const isPlaceholder = (schema: JSONSchema7 | null) =>
      !schema || schema === instanceSchema || Object.keys(schema).length === 0;

    const problems: string[] = [];
    for (const route of routes) {
      const name = nameOf(route);
      const { schema, status = 200, example } = described[name];
      const { schemas, statuses } = await dryRun(route, example);
      const checked = schemas.filter((one) => name === 'POST /instance/create' || !isPlaceholder(one));

      if (checked.length > 1 || checked[0] !== schema) problems.push(`${name}: the schema is not the one it checks`);
      // The service that refuses is not here: the route would answer 201. The integration test sees the 400.
      if (statuses[0] !== (alwaysRefused.includes(name) ? 201 : status)) problems.push(`${name}: says ${status} and answers ${statuses[0]}`);
    }
    expect(problems).toEqual([]);
    expect(Object.keys(described).filter((name) => described[name].status >= 400)).toEqual(alwaysRefused);
  });

  it('has an example that the validator accepts, with documented fields only', () => {
    const problems: string[] = [];
    for (const route of routes) {
      const name = nameOf(route);
      const { example, schema } = described[name];
      const operation = operationOf(route);
      const body = operation.requestBody?.content['application/json'].schema;
      const inQuery = operation.parameters.filter((parameter: any) => parameter.in === 'query');
      const fields = new Set([...Object.keys(body?.properties ?? {}), ...inQuery.map((parameter: any) => parameter.name)]);

      if (fields.size && !example) problems.push(`${name}: takes data and has no example`);
      for (const field of Object.keys(example ?? {})) if (!fields.has(field)) problems.push(`${name}: "${field}" is not described`);
      if (schema && example) problems.push(...validate(example, schema).errors.map((error) => `${name}: ${error.stack}`));
      if (body && !ajv.validate(body, example)) problems.push(`${name}: the example does not fit the published schema`);
    }
    expect(problems).toEqual([]);
  });

  it('only marks as unused, or required, fields that exist', () => {
    const at = (schema: any, path: string) => path.split('.').reduce((one, key) => (one?.items ?? one)?.properties?.[key], schema);
    const problems = Object.entries(described).flatMap(([name, { schema, unused = [], required = [], unchecked = {}, query = {} }]) => [
      ...unused.filter((path) => !at(schema, path)).map((path) => `${name}: ${path} is not in the validator`),
      ...required.filter((key) => !unchecked[key] && !query[key] && !at(schema, key)).map((key) => `${name}: ${key} is not described`),
    ]);
    expect(problems).toEqual([]);
  });

  it('keeps the types of the fields that only the rules of the validator name', () => {
    const { where } = document.paths['/chat/findMessages/{instanceName}'].post.requestBody.content['application/json'].schema.properties;
    expect(where.properties.key.properties).toMatchObject({
      id: { type: 'string' },
      remoteJid: { type: 'string', description: 'Address of the chat.' },
      fromMe: { type: 'boolean' },
    });
  });

  it('gives the file of an upload as a part of the form', () => {
    const { content } = document.paths['/message/sendMedia/{instanceName}'].post.requestBody;
    expect(content['multipart/form-data'].schema.properties).toMatchObject({
      number: { type: 'string' },
      file: { format: 'binary' },
    });
  });

  it('starts a form with its optional texts empty, and without the fields that an empty text would break', () => {
    const forms = routes.map((route) => operationOf(route).requestBody?.content['multipart/form-data']?.schema).filter(Boolean);
    expect(forms).toHaveLength(5);
    for (const { properties, required } of forms) {
      for (const [name, field] of Object.entries<any>(properties)) {
        expect(field.default, name).toBe(required.includes(name) ? undefined : '');
        expect(name).not.toMatch(/^(media|audio|video|sticker|mimetype|gif\w+)$/);
      }
    }
  });

  it('describes what each item of a list takes', () => {
    const itemOf = (path: string, list: string) =>
      document.paths[path].post.requestBody.content['application/json'].schema.properties[list].items;

    expect(itemOf('/message/sendButtons/{instanceName}', 'buttons')).toMatchObject({
      required: ['type'],
      properties: { copyCode: { type: 'string' }, displayText: { type: 'string' } },
    });
    expect(Object.keys(itemOf('/chat/markMessageAsRead/{instanceName}', 'readMessages').properties)).toEqual([
      'id',
      'remoteJid',
      'fromMe',
      'participant',
    ]);
    expect(itemOf('/message/sendCarousel/{instanceName}', 'cards').properties).toHaveProperty('title');
  });

  it('leaves the validators as they were', async () => {
    const { textMessageSchema } = await import('@validate/validate.schema');
    expect(textMessageSchema).toMatchObject({ $id: expect.any(String), properties: { number: { description: 'Invalid format' } } });
    expect(JSON.stringify(document)).not.toMatch(/\$id|Invalid format/);
  });
});

describe('who can call a route', () => {
  it('says which key opens it, or what it asks for instead', () => {
    const open = routes.filter(({ access }) => !access);
    expect(open.filter((route) => !described[nameOf(route)].access).map(nameOf)).toEqual([]);
    expect(routes.filter((route) => route.access && described[nameOf(route)].access).map(nameOf)).toEqual([]);

    expect(document.paths['/instance/create'].post.security).toEqual([{ globalKey: [] }]);
    expect(document.paths['/baileys/sendNode/{instanceName}'].post.security).toEqual([{ globalKey: [] }]);
    expect(document.paths['/message/sendText/{instanceName}'].post.security).toEqual([{ instanceKey: [] }, { globalKey: [] }]);
    expect(document.paths['/webhook/meta'].post.security).toEqual([]);
  });

  it('matches the guard of each route', async () => {
    const { authGuard } = await import('@api/guards/auth.guard');
    for (const { handlers, access } of routes) {
      expect(access === 'global').toBe(handlers.includes(authGuard.globalApikey));
      expect(access === 'instance').toBe(!handlers.includes(authGuard.globalApikey) && handlers.includes(authGuard.apikey));
    }
  });
});

describe('the document', () => {
  it('is valid OpenAPI 3.1', async () => {
    const { valid, errors } = await new OpenApiValidator().validate(JSON.parse(JSON.stringify(document)));
    expect(errors).toBeUndefined();
    expect(valid).toBe(true);
    expect(document.openapi).toBe('3.1.0');
  });

  // The validator of OpenAPI does not look inside them.
  it('has valid schemas', () => {
    for (const operation of routes.map(operationOf)) {
      const inBody = Object.values<any>(operation.requestBody?.content ?? {}).map(({ schema }) => schema);
      for (const schema of [...inBody, ...operation.parameters.map((parameter: any) => parameter.schema)]) ajv.compile(schema);
    }
  });

  it('gives each operation its own id', () => {
    const ids = routes.map((route) => operationOf(route).operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('tells nothing about this server: no version, no address, no name of the product by hand', async () => {
    const { version } = JSON.parse((await import('fs')).readFileSync('package.json', 'utf8'));
    expect(document.info).toMatchObject({ title: TITLE, version: 'current' });
    expect(document.servers).toEqual([{ url: '.', description: 'This server' }]);

    const texts: string[] = [];
    const walk = (value: unknown, key = '') => {
      if (typeof value === 'string' && ['title', 'summary', 'description', 'name'].includes(key)) texts.push(value);
      else if (value && typeof value === 'object') for (const [name, inner] of Object.entries(value)) walk(inner, name);
    };
    walk(document);
    // Between backticks there are names of variables and paths, which are what they are.
    // The notice that LICENSE asks for is the only one with names.
    const notice =
      '**This system uses Evolution API.** YapYeti is based on Evolution API, by Evolution Foundation, and is not affiliated with it.';
    expect(document.info.description.split('\n')[0]).toBe(notice);
    const prose = texts.map((text) => text.replace(notice, '').replace(/`[^`]*`/g, '')).filter((text) => !/^evolutionBotId$/.test(text));
    expect(prose.filter((text) => /ozeon|evolution|yapyeti/i.test(text))).toEqual([]);
    expect(JSON.stringify({ ...document, openapi: undefined })).not.toContain(`"${version}"`);
    // Made-up phones only: the range that nobody has.
    expect([...JSON.stringify(document).matchAll(/\b\d{11}(?=@s\.whatsapp)/g)].filter(([phone]) => !phone.startsWith('155501000'))).toEqual([]);
  });

  it('shows what every route gives back, or there is a reason not to', () => {
    const isEmpty = (route: LiveRoute) => {
      const [success] = Object.values<any>(operationOf(route).responses);
      return !success.content;
    };
    const excused = (name: string) => withoutExample.some(([pattern]) => pattern.test(name));
    const names = routes.filter(isEmpty).map(nameOf);
    expect(names.filter((name) => !excused(name))).toEqual([]);
  });

  it('has no recorded answer for a route that is gone', async () => {
    const { answers } = await import('@api/openapi/answers');
    expect(Object.keys(answers).filter((name) => !described[name])).toEqual([]);
  });
});

describe('the page', () => {
  const closers: (() => void)[] = [];
  afterEach(() => {
    closers.splice(0).forEach((close) => close());
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function serve(env: Record<string, string> = {}) {
    vi.resetModules();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const app = express();
    // As a proxy that puts the server under a prefix does.
    app.use('/prefix', await loadRouter());
    const server = app.listen(0, '127.0.0.1');
    closers.push(() => server.close());
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/prefix`;
    return (path: string) => fetch(base + path, { redirect: 'manual' });
  }

  it('is served whole by the server, without a key', async () => {
    const get = await serve();
    const page = await get('/docs');
    const html = await page.text();

    expect(page.status).toBe(200);
    const addresses = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(([, address]) => address);
    expect(addresses.length).toBeGreaterThan(3);
    for (const address of addresses.filter((one) => one !== 'data:,')) {
      expect(address).not.toMatch(/^\/|:/);
      expect((await get(`/${address}`)).status, address).toBe(200);
    }
    expect((await (await get('/openapi.json')).json()).info.title).toBe(html.match(/<title>(\S+)/)[1]);
  });

  it('only lets the page run its own code and talk to this server', async () => {
    const get = await serve();
    const page = await get('/docs');
    const policy = page.headers.get('content-security-policy');

    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("connect-src 'self';");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/https?:|\*|unsafe-eval/);
    expect(await page.text()).not.toMatch(/<script>|onload=/);
    // The viewer would send the address of the server to a site of its authors.
    expect(await (await get('/docs/page.js')).text()).toContain('validatorUrl: null');
  });

  it('serves nothing else of the viewer', async () => {
    const get = await serve();
    for (const path of ['/docs/package.json', '/docs/index.html', '/docs/swagger-ui.css.map', '/docs/..%2f..%2fpackage.json']) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it('works with a slash at the end', async () => {
    const answer = await (await serve())('/docs/');
    expect(answer.status).toBe(302);
    expect(answer.headers.get('location')).toBe('../docs');
  });

  it('is gone with SERVER_DISABLE_DOCS=true', async () => {
    const get = await serve({ SERVER_DISABLE_DOCS: 'true' });
    for (const path of ['/docs', '/docs/page.js', '/openapi.json']) expect((await get(path)).status, path).toBe(404);
    expect((await get('/')).status).toBe(200);
  });
});

it('says that a request can be repeated while the server starts, only where the server answers it', () => {
  const says = (path: string, method: string) => {
    const { responses } = (document as any).paths[path][method];
    return /`nothingSent: true` and `Retry-After`/.test(responses[503]?.description ?? '');
  };
  expect(says('/message/sendText/{instanceName}', 'post')).toBe(true);
  expect(says('/webhook/find/{instanceName}', 'get')).toBe(true);
  expect(says('/typebot/create/{instanceName}', 'post')).toBe(false);
  for (const path of ['/settings/sendLimits', '/settings/resumeSending', '/webhook/evolution/secret'])
    expect(says(`${path}/{instanceName}`, 'post'), path).toBe(false);
  // Without a key, and so without the guard that answers it.
  expect(says('/chatwoot/webhook/{instanceName}', 'post')).toBe(false);
});
