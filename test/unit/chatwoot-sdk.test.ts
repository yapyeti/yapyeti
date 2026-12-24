import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { type AddressInfo, connect } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configService } from '@config/env.config';
import ChatwootClient from '@figuro/chatwoot-sdk';
import { request } from '@figuro/chatwoot-sdk/dist/core/request';
import { protectChatwootSdk } from '@utils/chatwootSdkHttp';

const sdkAxios = createRequire(createRequire(import.meta.url).resolve('@figuro/chatwoot-sdk'))('axios');

let server: Server;
let answer: RequestListener;
let seen: { method: string; url: string; token: unknown; body: string }[];
let config: any;

const PROXY_VARIABLES = [
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'npm_config_http_proxy',
  'npm_config_proxy',
];

beforeEach(async () => {
  for (const name of PROXY_VARIABLES) {
    vi.stubEnv(name, '');
    vi.stubEnv(name.toUpperCase(), '');
  }
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
    key === 'OUTBOUND' ? { ALLOW_PRIVATE_NETWORK: true } : get(key)) as any);
  seen = [];
  answer = (_req, res) => void res.setHeader('content-type', 'application/json').end('{"payload":[{"id":1}]}');
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, token: req.headers['api_access_token'], body });
    answer(req, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  config = {
    basePath: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    with_credentials: true,
    token: 'tok',
  };
  protectChatwootSdk();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

// The SDK asks for an earlier axios than the one it gets: see `overrides` in package.json.
describe('the Chatwoot SDK', () => {
  it('sends what it always did', async () => {
    const client = new ChatwootClient({ config });
    const accountId = 1;

    expect(await client.contacts.search({ accountId, q: '+1 2&ñ' } as any)).toEqual({ payload: [{ id: 1 }] });
    await client.contacts.create({ accountId, data: { name: 'Año 😀' } as any });
    await client.messages.create({ accountId, conversationId: 2, data: { content: 'hi', message_type: 'incoming' } });
    await request(config, { method: 'GET', url: '/x', query: { a: [1, 2], b: { c: 'd e' } } });

    const [search, contact, message, query] = seen;
    expect(search).toMatchObject({ method: 'GET', token: 'tok' });
    expect(search.url).toBe('/api/v1/accounts/1/contacts/search?q=%2B1%202%26%C3%B1&page=1');
    expect(JSON.parse(contact.body)).toEqual({ name: 'Año 😀' });
    expect(message.url).toBe('/api/v1/accounts/1/conversations/2/messages');
    expect(message.body).toMatch(/name="content"\r\n\r\nhi\r\n[^]*name="message_type"\r\n\r\nincoming\r\n/);
    expect(query.url).toBe('/x?a=1&a=2&b%5Bc%5D=d%20e');
  });

  it('gives the status and the answer of an error', async () => {
    answer = (_req, res) => void res.writeHead(422, { 'content-type': 'application/json' }).end('{"message":"bad"}');
    await expect(request(config, { method: 'GET', url: '/x' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 422,
      body: { message: 'bad' },
    });
  });

  it('does not read an answer without an end', async () => {
    answer = (_req, res) => void res.end(Buffer.alloc(11 * 1024 * 1024));
    await expect(request(config, { method: 'GET', url: '/x' })).rejects.toThrow(/maxContentLength/);
  });

  it('does not send more than it did', async () => {
    const body = { text: 'a'.repeat(11 * 1024 * 1024) };
    await expect(request(config, { method: 'POST', url: '/x', body })).rejects.toThrow(/maxBodyLength/);
    expect(seen).toEqual([]);
  });

  it('uses the proxy of the server when it always did', async () => {
    vi.stubEnv('ALL_PROXY', 'http://127.0.0.1:1');
    vi.stubEnv('npm_config_proxy', 'http://127.0.0.1:1');
    await request(config, { method: 'GET', url: '/direct' });

    vi.stubEnv('HTTP_PROXY', config.basePath);
    await request({ ...config, basePath: 'http://chat.example.test' }, { method: 'GET', url: '/proxied' });
    expect(seen.map(({ url }) => url)).toEqual(['/direct', 'http://chat.example.test/proxied']);
  });

  it('does not follow a redirect to the internal network', async () => {
    vi.mocked(configService.get).mockImplementation((() => ({ ALLOW_PRIVATE_NETWORK: false })) as any);
    protectChatwootSdk();
    const { port } = server.address() as AddressInfo;
    const agent = sdkAxios.defaults.httpAgent;
    const connectPublic = agent.createConnection.bind(agent);
    // Everything runs on this machine, so only the first server is taken for a public one.
    agent.createConnection = (options: any, done: any) =>
      options.host === 'chat.example.test' ? connect(port, '127.0.0.1') : connectPublic(options, done);
    answer = (_req, res) => void res.writeHead(302, { location: `http://127.0.0.1:${port}/inside` }).end();

    const asked = request({ ...config, basePath: `http://chat.example.test:${port}` }, { method: 'GET', url: '/x' });
    await expect(asked).rejects.toThrow(/private or internal network/);
    expect(seen.map(({ url }) => url)).toEqual(['/x']);
  });
});
