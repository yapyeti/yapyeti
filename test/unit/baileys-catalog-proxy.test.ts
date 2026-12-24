import https from 'node:https';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

const lib = join(dirname(createRequire(__filename).resolve('baileys/package.json')), 'lib');

describe('catalog requests of Baileys', () => {
  it('do not follow a redirect, which would take the token to another server', async () => {
    const { makeBusinessGraphQLClient } = await import(pathToFileURL(join(lib, 'Socket/business-graphql.js')).href);
    const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('redirected'));
    const client = makeBusinessGraphQLClient({ query: vi.fn(), ws: { on: vi.fn() }, getMeId: vi.fn(), logger: {}, config: {} });

    await expect(client.executeCatalogQuery('1', {})).rejects.toThrow('redirected');
    expect(request.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    request.mockRestore();
  });

  it('leave through the proxy of the instance', async () => {
    const { makeBusinessGraphQLClient } = await import(pathToFileURL(join(lib, 'Socket/business-graphql.js')).href);
    const fetchAgent = new https.Agent();
    const connect = vi.fn((_options: { host?: string }) => {
      throw new Error('stopped at the proxy');
    });
    fetchAgent.createConnection = connect as any;
    const client = makeBusinessGraphQLClient({
      query: vi.fn(),
      ws: { on: vi.fn() },
      getMeId: () => '34600000000:1@s.whatsapp.net',
      logger: { debug: vi.fn() },
      config: { fetchAgent },
    });

    await expect(client.executeCatalogQuery('1', {})).rejects.toThrow('stopped at the proxy');
    expect(connect.mock.calls[0][0]).toMatchObject({ host: 'graph.whatsapp.com' });
  });
});
