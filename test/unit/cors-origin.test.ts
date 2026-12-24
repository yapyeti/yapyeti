// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { once } from 'node:events';

import cors from 'cors';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { corsOrigin, isCorsOriginAllowed } from '@utils/corsOrigin';

describe('isCorsOriginAllowed', () => {
  const allowed = ['https://manager.example.test'];

  it('allows a request without Origin, which no cross-site browser read sends', () => {
    expect(isCorsOriginAllowed(allowed, undefined)).toBe(true);
  });

  it('allows the configured origins and refuses the others', () => {
    expect(isCorsOriginAllowed(allowed, 'https://manager.example.test')).toBe(true);
    expect(isCorsOriginAllowed(allowed, 'https://attacker.example.test')).toBe(false);
  });

  it('allows every origin with *', () => {
    expect(isCorsOriginAllowed(['*'], 'https://attacker.example.test')).toBe(true);
  });
});

describe('the server behind its CORS list', () => {
  const OWN = 'https://api.example.test';
  let server: any;

  async function call(origin: string | undefined, serverUrl: string | undefined, headers: Record<string, string> = {}) {
    const app = express();
    app.use(cors({ origin: corsOrigin(['https://manager.example.test'], serverUrl) }));
    app.post('/', (_req, res) => void res.json({}));
    app.use((error: any, _req: any, res: any, _next: any) => void res.status(error.status ?? 500).json(error));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(url, { method: 'POST', headers: { ...headers, ...(origin && { origin }) } });
    return { status: res.status, readable: res.headers.get('access-control-allow-origin'), body: await res.json() };
  }
  afterEach(() => server.close());

  it.each([OWN, `${OWN}/`, `${OWN}/evolution`, 'https://API.example.test:443'])('takes its own address: %s', async (url) => {
    expect(await call(OWN, url)).toMatchObject({ status: 200, readable: OWN });
  });

  it('refuses another one, and says why', async () => {
    for (const origin of ['https://attacker.example.test', 'http://api.example.test', `${OWN}.attacker.test`, 'null'])
      expect(await call(origin, OWN)).toMatchObject({ status: 403, readable: null, body: { message: ['Not allowed by CORS'] } });
  });

  it('does not believe the headers that say which address it has', async () => {
    const host = 'attacker.example.test';
    const headers = { 'x-forwarded-host': host, 'x-forwarded-proto': 'https', forwarded: `host=${host};proto=https` };
    expect(await call(`https://${host}`, OWN, headers)).toMatchObject({ status: 403, readable: null });
  });

  it.each([undefined, '', 'not an address', 'file:///srv'])('has no address of its own with %j', async (url) => {
    expect(await call('null', url)).toMatchObject({ status: 403 });
    expect(await call('https://manager.example.test', url)).toMatchObject({ status: 200 });
  });
});
