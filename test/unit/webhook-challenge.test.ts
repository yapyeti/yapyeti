import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ metaController: {}, evoHubController: {} }));

// First: the routers and the abstract one import each other.
import '@api/integrations/channel/evohub/evohub.controller';

import { EvoHubRouter } from '@api/integrations/channel/evohub/evohub.router';
import { MetaRouter } from '@api/integrations/channel/meta/meta.router';
import { ConfigService } from '@config/env.config';

const TOKEN = 'verify-token-of-this-suite';
let server: ReturnType<express.Express['listen']>;
let base: string;

beforeEach(async () => {
  vi.stubEnv('WA_BUSINESS_TOKEN_WEBHOOK', TOKEN);
  vi.stubEnv('EVOLUTION_HUB_TOKEN_WEBHOOK', TOKEN);
  const config = new ConfigService();
  const app = express().use(new MetaRouter(config).router).use(new EvoHubRouter(config).router);
  await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', () => resolve())));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.close();
  vi.unstubAllEnvs();
});

it.each([
  ['/webhook/meta', 'WA_BUSINESS_TOKEN_WEBHOOK'],
  ['/webhook/evohub', 'EVOLUTION_HUB_TOKEN_WEBHOOK'],
])('GET %s refuses a wrong token, and the log says where the good one is', async (path, variable) => {
  const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  for (const query of ['hub.verify_token=wrong-one&', '', `hub.verify_token=${TOKEN}&hub.verify_token=${TOKEN}&`]) {
    const res = await fetch(`${base}${path}?${query}hub.challenge=1158201444`);
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('Error, wrong validation token');
  }
  const lines = JSON.stringify(logged.mock.calls);
  logged.mockRestore();
  expect(lines).toContain(variable);
  expect(lines).not.toMatch(new RegExp(`${TOKEN}|wrong-one`));
});

describe.each(['/webhook/meta', '/webhook/evohub'])('GET %s', (path) => {
  const ask = (query: string) => fetch(`${base}${path}?${query}`);

  it('gives the challenge back as plain text', async () => {
    const res = await ask(`hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=1158201444`);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('1158201444');
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('does not give it back with another token, without one or when it is not text', async () => {
    for (const query of [
      'hub.verify_token=other&hub.challenge=1158201444',
      'hub.challenge=1158201444',
      `hub.verify_token=${TOKEN}&hub.challenge=1158201444&hub.challenge=2`,
    ]) {
      const res = await ask(query);
      expect(await res.text()).not.toContain('1158201444');
      expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    }
  });
});
