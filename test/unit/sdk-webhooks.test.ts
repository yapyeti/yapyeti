import { once } from 'events';
import { createServer } from 'http';
import { sign } from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import { inspect } from 'util';
import { describe, expect, it } from 'vitest';

import { readUncheckedWebhook, readWebhook, type WebhookRequest, YapYetiWebhookError } from '../../sdk/typescript/src';
import { receivedMessage } from '../../src/api/openapi/webhooks';
import { configService, type Webhook } from '../../src/config/env.config';

// What sdk/typescript does with an event. The integration test receives one from the server itself.

const jwtKey = 'text-that-only-both-know';
const claims = { app: 'evolution', action: 'webhook' };
const token = (key = jwtKey, options: object = {}, payload: object = claims) =>
  `Bearer ${sign(payload, key, { algorithm: 'HS256', expiresIn: 600, ...options })}`;
const request = (authorization = token(), body: unknown = receivedMessage): WebhookRequest => ({
  headers: { authorization },
  body,
});
const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'accepted',
    (error) => (error instanceof YapYetiWebhookError ? error.status : error),
  );

describe('readWebhook', () => {
  it('reads what the server sends, however it arrives', async () => {
    const text = JSON.stringify(receivedMessage);
    const headers = { Authorization: token() };
    const forms: Record<string, WebhookRequest> = {
      'an object, as Express leaves it': { headers, body: receivedMessage },
      'a text': { headers, body: text },
      bytes: { headers, body: Buffer.from(text) },
      'a Request': new Request('https://example.com', { method: 'POST', headers, body: text }),
    };
    for (const [name, form] of Object.entries(forms)) {
      const event = await readWebhook(form, { jwtKey });
      expect(event, name).toMatchObject({ event: 'messages.upsert', instance: 'support' });
      if (event.event !== 'messages.upsert') expect.unreachable();
      else expect(event.data.message?.conversation).toBe('Is my order ready?');
    }
  });

  it('reads the request of node:http, and the server gets its answer although the event is too large', async () => {
    const seen: unknown[] = [];
    const server = createServer(async (req, res) => {
      const event = await readWebhook(req, { jwtKey, maxBytes: 1000 }).catch((error) => error);
      seen.push(event);
      res.writeHead(event instanceof YapYetiWebhookError ? event.status : 200).end();
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (body: unknown) =>
      (await fetch(url, { method: 'POST', headers: { authorization: token() }, body: JSON.stringify(body) })).status;

    try {
      expect(await post(receivedMessage)).toBe(200);
      expect(seen[0]).toMatchObject({ instance: 'support' });

      // The server does not send again what gets one of these: anything else, ten times.
      const { NON_RETRYABLE_STATUS_CODES } = configService.get<Webhook>('WEBHOOK').RETRY;
      const large = { ...receivedMessage, data: 'ñ'.repeat(500_000) };
      for (let i = 0; i < 10; i++) expect(NON_RETRYABLE_STATUS_CODES).toContain(await post(large));
      expect(seen[1]).toMatchObject({ message: 'The event is larger than `maxBytes`' });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('refuses what does not come from the server', async () => {
    const [head, payload, signature] = token().slice('Bearer '.length).split('.');
    const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const wrong = {
      'no token': '',
      'another key': token('another-key'),
      'an old token': token(jwtKey, { expiresIn: -120 }),
      'a token without an end': `Bearer ${sign(claims, jwtKey)}`,
      'a token for something else': token(jwtKey, {}, { action: 'login' }),
      'another algorithm': token(jwtKey, { algorithm: 'HS512' }),
      'no algorithm': `Bearer ${encoded({ alg: 'none' })}.${payload}.`,
      'no algorithm, with a signature': `Bearer ${encoded({ alg: 'none' })}.${payload}.${signature}`,
      'other content': `Bearer ${head}.${encoded({ ...claims, exp: 9999999999 })}.${signature}`,
      'something that is not base64': `Bearer ${head}.${payload}.a`,
      'another scheme': token().replace('Bearer', 'Basic'),
    };
    for (const [name, authorization] of Object.entries(wrong)) {
      expect(await statusOf(readWebhook(request(authorization), { jwtKey })), name).toBe(401);
    }
    expect(await statusOf(readWebhook({ headers: {}, body: receivedMessage }, { jwtKey }))).toBe(401);
    // The clocks of both servers can differ a little.
    expect(await statusOf(readWebhook(request(token(jwtKey, { expiresIn: -30 })), { jwtKey }))).toBe('accepted');
  });

  it('does not read the body of somebody that it does not know', async () => {
    const body = new ReadableStream({ pull: () => expect.unreachable('it was read') }, { highWaterMark: 0 });
    expect(await statusOf(readWebhook(request('', body), { jwtKey }))).toBe(401);
  });

  it('asks for the key: without it, there is nothing to check', async () => {
    for (const missing of ['', undefined]) {
      await expect(readWebhook(request(), { jwtKey: missing })).rejects.toThrow('`jwtKey` is missing');
    }
  });

  it('refuses what is not an event', async () => {
    for (const body of ['', 'hello', 'null', '[]', '{}', { event: 'call' }, { event: 1, instance: 'a' }, null]) {
      expect(await statusOf(readWebhook(request(token(), body), { jwtKey })), inspect(body)).toBe(400);
    }
  });
});

it('gives the key of the instance only to who asks for it', async () => {
  const event = await readUncheckedWebhook({ headers: {}, body: receivedMessage });
  expect(event.apikey).toBe(receivedMessage.apikey);
  for (const shown of [inspect(event, { depth: null }), JSON.stringify(event), JSON.stringify({ ...event })]) {
    expect(shown).toContain('messages.upsert');
    expect(shown).not.toContain(receivedMessage.apikey);
  }
});
