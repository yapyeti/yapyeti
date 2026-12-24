import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const TOKEN = 'token-of-an-instance';
const hashOfSecret = vi.hoisted(() =>
  process.getBuiltinModule('node:crypto').createHash('sha256').update('own').digest('hex'),
);
vi.mock('@api/server.module', () => ({
  prismaRepository: {
    instance: {
      findFirst: async ({ where }: any) => {
        if (where.webhookSecret) return where.webhookSecret === hashOfSecret ? { id: 'i' } : null;
        if (where.token === 'database-down') throw new Error('Connection terminated');
        return ['token-of-an-instance', 'token-of-the-form'].includes(where.token) ? { id: 'i' } : null;
      },
    },
  },
}));

// The routes and the guards import each other: the routes go first, as in src/main.ts.
import '@api/routes/index.router';

import { readBody, readFile } from '@utils/requestBody';
import { type Auth, configService, type EvolutionChannel } from '@config/env.config';

const MB = 1024 * 1024;
const manyValues = (bytes: number) => Buffer.from(`[${'{},'.repeat(bytes / 3)}{}]`);
const media = (bytes: number) => JSON.stringify({ media: 'A'.repeat(bytes) });

let server: Server;
let url: string;
let read = 0;
let arrived = 0;

beforeAll(async () => {
  configService.get<Auth>('AUTHENTICATION').API_KEY.KEY = 'global-key';
  process.env.MEDIA_MAX_MB = '2';
  const app = express();
  app.use(readBody);
  app.post(
    '/file',
    readFile,
    (req: any, res) =>
      void res.json({ size: req.file?.size, text: req.body?.number, jids: req.body?.statusJidList?.length }),
  );
  app.use((req: any, res: any) => {
    read += 1;
    res.json({ size: JSON.stringify(req.body ?? null).length, raw: req.rawBody?.length });
  });
  app.use((error: any, _req: any, res: any, _next: any) => {
    res.status(error.status || 500).json({ message: error.message });
  });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.on('request', () => (arrived += 1));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  delete process.env.MEDIA_MAX_MB;
  server.closeAllConnections();
  server.close();
});

/** Does it, and waits until this many requests have come to the server. */
const arrive = async <T>(count: number, send: () => T): Promise<T> => {
  const before = arrived;
  const sent = send();
  await vi.waitFor(() => expect(arrived).toBe(before + count), 5000);
  return sent;
};

const post = async (path: string, body: BodyInit | Buffer, headers: Record<string, string> = {}) => {
  const answer = await fetch(url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body as BodyInit,
  });
  return { status: answer.status, body: (await answer.json()) as any };
};

describe('a body without a valid credential', () => {
  it.each([
    ['none', {}],
    ['one that does not exist', { apikey: 'other' }],
  ])('is cut when it grows past the limit: %s', async (_case, headers) => {
    const small = gzipSync(manyValues(60 * MB));
    expect(small.length).toBeLessThan(100_000);
    expect((await post('/any', small, { 'content-encoding': 'gzip', ...headers })).status).toBe(413);
    expect((await post('/any', media(6 * MB), headers)).status).toBe(413);
  });

  it('cannot carry too many values either', async () => {
    expect((await post('/any', manyValues(4 * MB))).status).toBe(413);
  });

  it('cannot hide them in another encoding', async () => {
    const body = Buffer.from(
      manyValues(4 * MB)
        .toString()
        .replaceAll('{', '+AHs-')
        .replaceAll(',', '+ACw-')
        .slice(0, 4 * MB),
    );
    const answer = await post('/any', body, { 'content-type': 'application/json; charset=utf-7' });
    expect(answer).toMatchObject({ status: 413, body: { message: ['The body has too many values'] } });
  });

  it('does not stop the others when it never arrives', async () => {
    const stalled = Array.from({ length: 80 }, () => {
      const headers = { 'content-type': 'application/json', 'content-length': 5 * MB };
      const req = request(`${url}/any`, { method: 'POST', headers });
      req.on('error', () => undefined).write('{');
      return req;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const size of [100, MB, 4 * MB]) expect((await post('/webhook/meta', media(size))).status).toBe(200);
    expect(stalled.some(({ destroyed }) => destroyed)).toBe(false);
    for (const req of stalled) req.destroy();
  });

  it.each([
    ['with its length', { 'content-length': 1024 * MB }],
    ['without its length', {}],
  ])('is not cut by one that is over its limit: %s', async (_case, extra) => {
    const headers = { 'content-type': 'application/json' };
    const body = media(MB);
    const slow = request(`${url}/webhook/meta`, {
      method: 'POST',
      headers: { ...headers, 'content-length': body.length },
    });
    const answer = once(slow, 'response');
    slow.write(body.slice(0, 1000));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const huge = request(`${url}/any`, { method: 'POST', headers: { ...headers, ...extra } });
    huge.on('error', () => undefined).on('response', (res) => res.resume());
    const part = Buffer.alloc(4 * MB, 32);
    for (let sent = 0; sent < 280 && !huge.destroyed; sent += 4)
      await new Promise((resolve) => {
        huge.write(part, resolve);
        huge.once('close', resolve);
      });
    slow.end(body.slice(1000));
    expect((await answer)[0].statusCode).toBe(200);
    huge.destroy();
  });

  it('is not cut by compressed ones, which count as whole from the start', async () => {
    const headers = { 'content-type': 'application/json' };
    const body = media(MB);
    const slow = request(`${url}/webhook/meta`, {
      method: 'POST',
      headers: { ...headers, 'content-length': body.length },
    });
    const answer = once(slow, 'response');
    slow.write(body.slice(0, 1000));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const others = Array.from({ length: 80 }, () => {
      const extra = { 'content-encoding': 'gzip', 'content-length': 1000 };
      const req = request(`${url}/any`, { method: 'POST', headers: { ...headers, ...extra } });
      req.on('error', () => undefined).flushHeaders();
      return req;
    });
    await vi.waitFor(() => expect(others[0].destroyed).toBe(true), 5000);
    slow.end(body.slice(1000));
    expect((await answer)[0].statusCode).toBe(200);
    for (const req of others) req.destroy();
  });

  it.each([
    ['plain', {}, Buffer.alloc(4 * MB, 32)],
    ['compressed', { 'content-encoding': 'gzip' }, gzipSync(Buffer.alloc(4 * MB, 32)).subarray(0, 2000)],
  ])('is cut when many stop halfway, the oldest first: %s', async (_case, extra, part) => {
    let cut = 0;
    const stalled = [];
    for (let i = 0; i < 80; i++) {
      const headers = { 'content-type': 'application/json', 'content-length': 5 * MB, ...extra };
      const req = request(`${url}/any`, { method: 'POST', headers });
      req.on('error', () => undefined).on('close', () => (cut += 1));
      await new Promise((resolve) => req.write(part, resolve));
      stalled.push(req);
    }
    await vi.waitFor(() => expect(cut).toBeGreaterThan(10), 5000);
    expect(stalled[0].destroyed).toBe(true);
    expect(stalled[79].destroyed).toBe(false);
    expect((await post('/webhook/meta', media(4 * MB))).status).toBe(200);
    for (const req of stalled) req.destroy();
  });

  it('is told to come back when the credential cannot be checked', async () => {
    expect((await post('/any', media(6 * MB), { apikey: 'database-down' })).status).toBe(503);
  });

  it('still reads the webhooks, with the bytes that were signed', async () => {
    const body = media(3 * MB);
    const answer = await post('/webhook/meta', body, {
      'x-hub-signature-256': createHmac('sha256', 's').digest('hex'),
    });
    expect(answer).toMatchObject({ status: 200, body: { raw: body.length } });
  });

  it('the Evolution channel gets media without a secret, and any size with it', async () => {
    const channel = configService.get<EvolutionChannel>('EVOLUTION_CHANNEL');
    expect((await post('/webhook/evolution', media(20 * MB))).status).toBe(200);
    expect((await post('/webhook/evolution', media(30 * MB))).status).toBe(413);

    channel.WEBHOOK_SECRET = 'secret';
    try {
      expect((await post('/webhook/evolution', media(20 * MB))).status).toBe(413);
      expect((await post('/webhook/evolution', media(30 * MB), { 'x-webhook-secret': 'secret' })).status).toBe(200);
      // An instance can have its own.
      expect((await post('/webhook/evolution', media(30 * MB), { 'x-webhook-secret': 'own' })).status).toBe(200);
      expect((await post('/webhook/evolution', media(30 * MB), { 'x-webhook-secret': 'other' })).status).toBe(413);
      expect((await post('/webhook/meta', media(30 * MB), { 'x-webhook-secret': 'own' })).status).toBe(413);
    } finally {
      channel.WEBHOOK_SECRET = '';
    }
  });
});

describe('a body with a credential', () => {
  it.each([TOKEN, 'global-key'])('carries media of tens of MB: %s', async (apikey) => {
    const body = media(60 * MB);
    expect(await post('/any', body, { apikey })).toMatchObject({ status: 200, body: { size: body.length } });
  });

  it('is refused before it is read into many values', async () => {
    const body = gzipSync(manyValues(60 * MB));
    const answer = await post('/any', body, { apikey: TOKEN, 'content-encoding': 'gzip' });
    expect(answer.status).toBe(413);
    expect(answer.body.message).toEqual(['The body has too many values']);
  });

  it('waits for the other large ones of its instance, without stopping the small ones', async () => {
    const open = (apikey: string) => {
      const req = request(`${url}/any`, { method: 'POST', headers: { apikey, 'content-type': 'application/json' } });
      req.on('error', () => undefined).write('{');
      return req;
    };
    // Their size is not known, so each of them could be of the largest.
    const first = await arrive(2, () => [open(TOKEN), open(TOKEN)]);
    const before = read;

    const third = post('/any', media(6 * MB), { apikey: TOKEN });
    expect((await post('/any', '{}', { apikey: TOKEN })).status).toBe(200);
    expect((await post('/any', media(6 * MB), { apikey: 'global-key' })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(read).toBe(before + 2);

    first[0].destroy();
    expect((await third).status).toBe(200);
    first[1].destroy();
  });
});

describe('the file of a form', () => {
  const form = (bytes: number, extra = 0) => {
    const data = new FormData();
    data.set('number', '1');
    for (let i = 0; i < extra; i++) data.set(`f${i}`, 'x');
    data.set('file', new Blob([Buffer.alloc(bytes)]), 'a.bin');
    return fetch(`${url}/file`, { method: 'POST', headers: { apikey: TOKEN }, body: data });
  };

  it('arrives whole under the limit', async () => {
    const answer = await form(MB);
    expect(await answer.json()).toEqual({ size: MB, text: '1' });
  });

  const send = (data: FormData, apikey = TOKEN) =>
    fetch(`${url}/file`, { method: 'POST', headers: { apikey }, body: data });

  it('goes with as many recipients as a status can have', async () => {
    const data = new FormData();
    for (const name of ['type', 'content', 'caption', 'backgroundColor', 'font']) data.set(name, 'x');
    for (let n = 0; n < 1000; n++) data.append('statusJidList[]', `${10_000_000_000 + n}`);
    const answer = await send(data);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ jids: 1000 });
  });

  it.each([
    ['its length', ['a[200000000]']],
    ['a name after it', ['a[200000000]', 'a[b]']],
  ])('is refused when a field makes a very long list: %s', async (_name, names) => {
    const data = new FormData();
    for (const name of names) data.append(name, 'x');
    const start = performance.now();
    expect((await send(data)).status).toBe(400);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('is refused with too much text, whatever the number of fields', async () => {
    process.env.MEDIA_MAX_MB = '50';
    try {
      const data = new FormData();
      for (let n = 0; n < 10; n++) data.set(`f${n}`, 'x'.repeat(MB - 10));
      expect((await send(data)).status).toBe(413);
    } finally {
      process.env.MEDIA_MAX_MB = '2';
    }
  });

  it('of any size gets its answer when it does not say its length', async () => {
    const headers = { apikey: 'global-key', 'content-type': 'multipart/form-data; boundary=x' };
    const req = request(`${url}/file`, { method: 'POST', headers });
    const errors: string[] = [];
    req.on('error', (error: any) => errors.push(error.code));
    const answer = once(req, 'response').catch(() => []);
    req.write('--x\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\n\r\n');
    for (let n = 0; n < 40 && !req.destroyed; n++) {
      await new Promise((resolve) => req.write(Buffer.alloc(MB), resolve));
    }
    req.end('\r\n--x--\r\n');
    expect((await answer)[0]?.statusCode).toBe(413);
    expect(errors).toEqual([]);
  });

  it('waits for the other large ones of its instance', async () => {
    process.env.MEDIA_MAX_MB = '200';
    try {
      const open = () => {
        const headers = {
          apikey: TOKEN,
          'content-type': 'multipart/form-data; boundary=x',
          'content-length': 150 * MB,
        };
        const req = request(`${url}/file`, { method: 'POST', headers });
        req.on('error', () => undefined).write('--x\r\n');
        return req;
      };
      const first = await arrive(1, open);
      let isDone = false;
      const data = new FormData();
      data.set('file', new Blob([Buffer.alloc(130 * MB)]), 'a.bin');
      const second = send(data).then((answer) => {
        isDone = true;
        return answer;
      });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(isDone).toBe(false);
      first.destroy();
      expect((await second).status).toBe(200);
    } finally {
      process.env.MEDIA_MAX_MB = '2';
    }
  });

  it('is refused over it, and so are too many fields', async () => {
    expect((await form(3 * MB)).status).toBe(413);
    expect((await form(10, 2100)).status).toBe(400);
  });
});
