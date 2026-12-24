import { ChildProcess, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { writeFileSync } from 'fs';
import { createServer, IncomingHttpHeaders } from 'http';
import type { AddressInfo } from 'net';
import { format, resolveConfig } from 'prettier';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { answers } from '../../src/api/openapi/answers';
import { recordedAnswers } from '../../src/api/openapi/recorded-answers';
import { receivedMessage } from '../../src/api/openapi/webhooks';
import { Answered, callDocumentedRoutes, differences, neutral, pixel } from '../support/documented-calls';
import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// What the documentation says, against a server that runs: its own examples are sent, and the answers compared.
// The server talks to a simulated WhatsApp, and has its own database, as in whatsapp-features.
const PORT = API_PORT + 1;
const CONTROL_PORT = API_PORT + 2;
const API = `http://127.0.0.1:${PORT}`;
const instance = `docs-${Date.now().toString(36)}`;
const databaseName = instance.replace('-', '_');
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;
const RECORDED = 'src/api/openapi/recorded-answers.ts';

let api: ChildProcess;

beforeAll(async () => {
  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(CONTROL_PORT),
    CACHE_REDIS_PREFIX_KEY: instance,
    VOIP_ENABLED: 'false',
    S3_ENABLED: 'false',
    N8N_ENABLED: 'true',
    EVOAI_ENABLED: 'true',
    FLOWISE_ENABLED: 'true',
    // The events of the test go to this machine.
    OUTBOUND_ALLOW_PRIVATE_NETWORK: 'true',
    // As a server has it until somebody changes it.
    SERVER_DISABLE_DOCS: '',
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  api = spawn(process.execPath, ['--import', './test/support/simulated-whatsapp.mjs', 'dist/main.js'], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitForHttp(`${API}/`, api, 120_000);
});

afterAll(async () => {
  if (api?.exitCode === null) {
    api.kill('SIGTERM');
    await once(api, 'exit');
  }
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

it('serves the page, its files and the document without a key', async () => {
  for (const [path, type] of [
    ['docs', 'text/html'],
    ['docs/swagger-ui-bundle.js', 'javascript'],
    ['docs/swagger-ui.css', 'text/css'],
    ['docs/page.js', 'javascript'],
    ['openapi.json', 'application/json'],
  ]) {
    const res = await fetch(`${API}/${path}`);
    expect(res.status, path).toBe(200);
    expect(res.headers.get('content-type'), path).toContain(type);
    await res.arrayBuffer();
  }
});

/** A second of silence. */
function wav() {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + 32000, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(32000, 40);
  return Buffer.concat([header, Buffer.alloc(32000)]);
}

const headers = { apikey: GLOBAL_API_KEY };
const post = (url: string, data: unknown) =>
  fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(data) });

async function connected(name: string) {
  await post(`${API}/instance/create`, { instanceName: name, integration: 'WHATSAPP-BAILEYS', qrcode: true });
  await vi.waitFor(
    async () => {
      const state = await (await fetch(`${API}/instance/connectionState/${name}`, { headers })).json();
      expect(state.instance?.state).toBe('open');
    },
    { timeout: 20_000, interval: 250 },
  );
  return name;
}

it('takes a file in the routes that offer a form for it', async () => {
  const { paths } = await (await fetch(`${API}/openapi.json`)).json();
  const withForm = Object.keys(paths).filter((path) => paths[path].post?.requestBody?.content['multipart/form-data']);
  // The page sends the optional texts that nobody filled as empty ones.
  const empty = { fileName: '', caption: '' };
  const files: [string, Buffer, Record<string, string>][] = [
    ['/message/sendMedia/{instanceName}', Buffer.from(pixel, 'base64'), { mediatype: 'image', ...empty }],
    ['/message/sendMedia/{instanceName}', Buffer.from('%PDF-1.4'), { mediatype: 'document', ...empty, fileName: 'order.pdf' }],
    ['/message/sendMedia/{instanceName}', wav(), { mediatype: 'audio', ...empty, fileName: 'note.wav' }],
    ['/message/sendWhatsAppAudio/{instanceName}', wav(), {}],
    ['/message/sendMedia/{instanceName}', Buffer.from('%PDF-1.4'), { mediatype: 'document', ...empty }],
    ['/message/sendSticker/{instanceName}', Buffer.from(pixel, 'base64'), {}],
    [
      '/message/sendStatus/{instanceName}',
      Buffer.from(pixel, 'base64'),
      { type: 'image', caption: '', backgroundColor: '', allContacts: '', statusJidList: '15550100001' },
    ],
  ];
  // The round video needs a real one, which is not worth keeping here.
  expect(withForm.sort()).toEqual([...new Set(files.map(([path]) => path)), '/message/sendPtv/{instanceName}'].sort());

  const name = await connected(`${instance}-form`);
  // By default, few messages can go to somebody who never wrote.
  await post(`${API}/settings/sendLimits/${name}`, { perMinute: 60, perDay: 2000, unknownPerDay: 100, typingMs: 1 });
  for (const [path, file, fields] of files) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ number: '15550100001', ...fields })) form.append(key, value);
    form.append('file', new Blob([file]), 'file');
    const res = await fetch(API + path.replace('{instanceName}', name), { method: 'POST', headers, body: form });
    expect(res.status, `${path}: ${await res.clone().text()}`).toBe(201);
  }
});

it('sends a message that arrives as the page says', async () => {
  const received: { path: string; headers: IncomingHttpHeaders; body: any }[] = [];
  const listener = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.end();
  }).listen(0, '127.0.0.1');
  await once(listener, 'listening');

  try {
    const name = await connected(`${instance}-events`);
    const url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/hook`;
    const settings = { enabled: true, url, byEvents: true, headers: { jwt_key: 'some-key' }, events: ['MESSAGES_UPSERT'] };
    expect((await post(`${API}/webhook/set/${name}`, { webhook: settings })).status).toBe(201);
    const { key, pushName, message, messageTimestamp } = receivedMessage.data;
    await post(`http://127.0.0.1:${CONTROL_PORT}/emit`, {
      event: 'messages.upsert',
      data: { type: 'notify', messages: [{ key, pushName, message, messageTimestamp }] },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 20_000, interval: 250 });

    const [{ path, headers: sent, body }] = received;
    expect(path).toBe('/hook/messages-upsert');
    expect(sent.authorization).toMatch(/^Bearer /);
    expect(sent).not.toHaveProperty('jwt_key');
    expect(sent).toMatchObject({ 'x-instance-name': name, 'x-event-type': 'messages.upsert' });
    expect(body).toMatchObject({ event: receivedMessage.event, instance: name, destination: url });
    expect(differences(receivedMessage, body)).toEqual([]);
    expect(body.data).toMatchObject({ ...receivedMessage.data, instanceId: expect.any(String) });

    // A reply: the page says where its text and what it replies to are.
    const contextInfo = { stanzaId: key.id, participant: key.remoteJid, quotedMessage: message };
    const reply = { extendedTextMessage: { text: 'Any news?', contextInfo } };
    await post(`http://127.0.0.1:${CONTROL_PORT}/emit`, {
      event: 'messages.upsert',
      data: { type: 'notify', messages: [{ key: { ...key, id: `${key.id.slice(0, -1)}0` }, pushName, message: reply, messageTimestamp }] },
    });
    await vi.waitFor(() => expect(received).toHaveLength(2), { timeout: 20_000, interval: 250 });
    const { data } = received[1].body;
    expect(data).toMatchObject({ messageType: 'conversation', message: { conversation: 'Any news?' }, contextInfo });
    expect(data.message).not.toHaveProperty('extendedTextMessage');
  } finally {
    listener.close();
  }
});

const hasContent = (body: unknown) => body != null && !(Array.isArray(body) && !body.length);

it('answers to the documented examples with the documented status and fields', async () => {
  const done = await callDocumentedRoutes(API, `http://127.0.0.1:${CONTROL_PORT}`, GLOBAL_API_KEY, instance);
  expect(done.length).toBeGreaterThan(150);

  const refused = done.filter(({ status, expected }) => status !== expected);
  expect(refused).toEqual([]);

  const real = Object.fromEntries(
    done.filter(({ body }) => hasContent(body)).map(({ route, body }: Answered) => [route, neutral(body, instance)]),
  );
  if (process.env.RECORD_ANSWERS === 'true') return record(real);

  // The recorded one first: the page replaces some that the simulated WhatsApp gives incomplete.
  const documented = { ...answers, ...recordedAnswers };
  const wrong = Object.entries(real).flatMap(([route, body]) =>
    route in documented ? differences(documented[route], body).map((text) => `${route}: ${text}`) : `${route}: has no answer`,
  );
  // If the change is meant: RECORD_ANSWERS=true npm run test:integration -- openapi
  expect(wrong).toEqual([]);
}, 120_000);

async function record(real: Record<string, unknown>) {
  const source = `/**
 * What the API gave back to the examples of this documentation, with the ids, dates and names replaced.
 * Written by \`RECORD_ANSWERS=true npm run test:integration -- openapi\`: do not edit by hand.
 */
export const recordedAnswers: Record<string, unknown> = ${JSON.stringify(real)};
`;
  writeFileSync(RECORDED, await format(source, { ...(await resolveConfig(RECORDED)), parser: 'typescript' }));
}
