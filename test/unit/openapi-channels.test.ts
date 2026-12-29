import { beforeAll, expect, it, vi } from 'vitest';

import type { LiveRoute } from '../../src/api/openapi/route-list';

// Which routes work in each kind of instance: the real controllers call the real class of the channel, and what is
// missing there, or only says that it is not available, has to be on the page.
const world = vi.hoisted(() => ({ channel: null as any, failures: [] as string[] }));

vi.mock('@api/server.module', async () => {
  const { readFileSync } = await import('fs');
  const { anything } = await import('../support/anything');
  const source = readFileSync('src/api/server.module.ts', 'utf8');
  const files = new Map([...source.matchAll(/^import { (\w+) } from '\.\/(.+)'/gm)].map(([, name, file]) => [name, file]));

  const waInstances = new Proxy({}, { get: () => world.channel });
  const waMonitor = new Proxy({}, { get: (_, name) => (name === 'waInstances' ? waInstances : anything[name]) });

  const controller = (className: string) =>
    new Proxy({}, {
      get: (_, method: string) => async (...args: unknown[]) => {
        const real = (await import(/* @vite-ignore */ `@api/${files.get(className)}`))[className];
        const self = new Proxy(Object.create(real.prototype), {
          get: (target, name) => (name === 'waMonitor' ? waMonitor : name in target ? target[name] : anything),
        });
        try {
          return await self[method](...args);
        } catch (error) {
          world.failures.push(String(error?.message?.message ?? error?.message ?? error));
          throw error;
        }
      },
    });

  return Object.fromEntries(
    [...source.matchAll(/^export const (\w+) = new (\w+)/gm)].map(([, name, className]) => {
      if (name === 'waMonitor') return [name, waMonitor];
      return [name, /Controller$/.test(className) ? controller(className) : anything];
    }),
  );
});
// The addresses of the examples are not looked up.
vi.mock('@utils/outboundAddress', async (original) => ({
  ...(await original<object>()),
  resolvePublicHost: () => Promise.reject(new Error('nothing leaves this test')),
  assertPublicMediaUrl: async () => undefined,
  assertPublicUrl: async () => undefined,
}));
// Neither are the ones that a bot calls on its own: the answer is that they do not exist.
vi.mock('node:dns', async (original) => ({
  ...(await original<object>()),
  lookup: (name: string, _options: object, callback: (error: Error) => void) =>
    setImmediate(callback, Object.assign(new Error(`getaddrinfo ENOTFOUND ${name}`), { code: 'ENOTFOUND' })),
}));
vi.mock('@utils/fetchLatestWaWebVersion', () => ({ fetchLatestWaWebVersion: { known: async () => [2, 3000, 1] } }));

let routes: LiveRoute[];
let document: any;
let described: Record<string, any>;
let anything: any;
let dryRun: typeof import('../support/dry-run').dryRun;

beforeAll(async () => {
  const { router } = await import('@api/routes/index.router');
  const { listRoutes } = await import('@api/openapi/route-list');
  const { apiRoutes, buildDocument } = await import('@api/openapi/document');
  const { areas } = await import('@api/openapi/areas');
  described = Object.assign({}, ...areas.map((area) => area.routes));
  ({ dryRun } = await import('../support/dry-run'));
  ({ anything } = await import('../support/anything'));
  routes = apiRoutes(listRoutes(router));
  document = buildDocument(routes, 'some-product');
}, 60_000);

const nameOf = ({ method, path }: LiveRoute) => `${method} ${path}`;
const operationOf = ({ method, path }: LiveRoute) => document.paths[path.replace(/:(\w+)/g, '{$1}')][method.toLowerCase()];

const REFUSES = /not available|não disponível/i;

/** An instance of that class: what works answers anything, what is missing is missing, and what refuses, refuses. */
function instanceOf(channel: any) {
  const own = (name: string) => {
    for (let one = channel; one?.prototype; one = Object.getPrototypeOf(one)) {
      const found = Object.getOwnPropertyDescriptor(one.prototype, name);
      if (found) return found;
      if (new RegExp(`^\\s*${name}( =|;)`, 'm').test(String(one))) return { value: anything };
    }
  };
  return new Proxy({}, {
    get: (_, name) => {
      const found = typeof name === 'string' ? own(name) : undefined;
      if (!found) return undefined;
      return REFUSES.test(String(found.value)) ? found.value : anything;
    },
  });
}

/** What says that the kind of instance is wrong: other failures come from the data or from what is not here. */
const WRONG_CHANNEL = /not available|only available|não disponível/i;
const MISSING = /^(this\.waMonitor\.waInstances\[.+\]|instance)\.\w+ is not a function/;

/** Routes that cannot work in the instances of that class, whatever they are given. */
async function failingIn(channel: any): Promise<string[]> {
  world.channel = instanceOf(channel);
  const failed: string[] = [];
  for (const route of routes.filter(({ path }) => path.includes(':instanceName'))) {
    world.failures = [];
    await dryRun(route, described[nameOf(route)].example, true).catch(() => undefined);
    // Nobody can tell from it that the kind of instance is wrong.
    expect(world.failures.filter((text) => MISSING.test(text)), nameOf(route)).toEqual([]);
    if (world.failures.some((text) => WRONG_CHANNEL.test(text))) failed.push(nameOf(route));
  }
  return failed;
}

it('says which routes only work in WhatsApp Web, or only in the official API', async () => {
  const { BusinessStartupService } = await import('@api/integrations/channel/meta/whatsapp.business.service');
  const { BaileysStartupService } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service');
  const notInOfficial = await failingIn(BusinessStartupService);
  const notInWeb = (await failingIn(BaileysStartupService)).filter((name) => !notInOfficial.includes(name));

  const saying = (text: string) =>
    routes.filter((route) => operationOf(route).description.includes(`**Where it works:** ${text}`)).map(nameOf);
  // These two are decided in the service, by the kind that is saved, and not by the class.
  const decidedInDatabase = (name: string) => name === 'POST /settings/sendLimits/:instanceName';
  const decidedInMeta = (name: string) => / \/template\//.test(name);

  expect(notInOfficial.length).toBeGreaterThan(90);
  expect(saying('WhatsApp Web instances only.').filter((name) => !decidedInDatabase(name)).sort()).toEqual(notInOfficial.sort());
  expect(notInWeb).toEqual(['POST /message/sendTemplate/:instanceName']);
  expect(saying('Instances of the official API only.').filter((name) => !decidedInMeta(name))).toEqual(notInWeb);
});

it('an instance of your own channel says what it cannot do', async () => {
  const { EvolutionStartupService } = await import('@api/integrations/channel/evolution/evolution.channel.service');
  expect((await failingIn(EvolutionStartupService)).length).toBeGreaterThan(90);
});
