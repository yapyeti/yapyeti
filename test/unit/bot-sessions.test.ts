import { beforeAll, expect, it, vi } from 'vitest';

const { asked } = vi.hoisted(() => ({ asked: [] as unknown[][] }));

vi.mock('@api/server.module', async () => {
  const { readFileSync } = await import('fs');
  const { anything } = await import('../support/anything');
  const names = [...readFileSync('src/api/server.module.ts', 'utf8').matchAll(/^export const (\w+)/gm)];
  const fetchSessions = async (...args: unknown[]) => (asked.push(args.slice(1)), []);
  const module = names.map(([, name]) => [name, /Controller$/.test(name) ? { fetchSessions } : anything]);
  return Object.fromEntries(module);
});

let routes: any[];
let dryRun: typeof import('../support/dry-run').dryRun;

beforeAll(async () => {
  const { router } = await import('@api/routes/index.router');
  const { listRoutes } = await import('@api/openapi/route-list');
  ({ dryRun } = await import('../support/dry-run'));
  routes = listRoutes(router).filter(({ path }) => path.includes('fetchSessions'));
}, 60_000);

it('the conversations of the seven bots can be those of one chat', async () => {
  expect(routes).toHaveLength(7);
  for (const route of routes) {
    asked.length = 0;
    await dryRun(route, { remoteJid: '2001@s.whatsapp.net' }, true);
    await dryRun(route, {}, true);
    await dryRun(route, { remoteJid: ['2001', '2002'] }, true);
    expect(asked.map(([, chat]) => chat), route.path).toEqual(['2001@s.whatsapp.net', undefined, undefined]);
  }
});
