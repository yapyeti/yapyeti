import { ChildProcess, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { eventually, ORIGIN, Panel, PASSWORD, Person, startPanel } from '../fixtures/web-panel';
import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// The panel against the built API, its database and the simulated WhatsApp: from the QR to a voice note.
const PORT = API_PORT + 1;
const WHATSAPP_PORT = API_PORT + 2;
const API = `http://127.0.0.1:${PORT}`;
const databaseName = `web_panel_${Date.now().toString(36)}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;

const INSTANCE = 'support';
const NUMBER = '15550100001';
const ANA = `${NUMBER}@s.whatsapp.net`;
const ANA_HIDDEN = '200000000000001@lid';
// The smallest photo, of one point.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
/** A second of silence. */
function sound() {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0).toString();
  header.writeUInt32LE(36 + 32_000, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(32_000, 40);
  return Buffer.concat([header, Buffer.alloc(32_000)]);
}

let api: ChildProcess;
let panel: Panel;
let key: string;
let owner: Person;
let team: Person;

const call = async (path: string, body?: unknown, apikey = GLOBAL_API_KEY): Promise<any> => {
  const res = await fetch(`${API}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { apikey, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return res.json();
};
const whatsapp = async (path: string, body?: unknown): Promise<any> => {
  const res = await fetch(`http://127.0.0.1:${WHATSAPP_PORT}/${path}`, {
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
  });
  return res.json();
};
/** Ana writes to the account, from the private address, as WhatsApp does today. */
const anaWrites = (id: string, message: object, key = {}) =>
  whatsapp('emit', {
    event: 'messages.upsert',
    data: {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: ANA_HIDDEN, remoteJidAlt: ANA, fromMe: false, addressingMode: 'lid', id, ...key },
          message,
          messageTimestamp: Math.floor(Date.now() / 1_000),
          pushName: 'Ana',
        },
      ],
    },
  });

beforeAll(async () => {
  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
    CACHE_REDIS_PREFIX_KEY: databaseName,
    // The files stay in the database, and are asked for to WhatsApp.
    S3_ENABLED: 'false',
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  api = spawn(process.execPath, ['--import', './test/support/simulated-whatsapp.mjs', 'dist/main.js'], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitForHttp(`${API}/`, api, 120_000);

  await whatsapp('unlink', {});
  key = (await call('instance/create', { instanceName: INSTANCE, integration: 'WHATSAPP-BAILEYS', qrcode: false }))
    .hash;
  panel = await startPanel({ YAPYETI_URL: API, INSTANCE, INSTANCE_KEY: key, POLL_SECONDS: '1' });
  owner = await new Person(panel).signIn('ana');
  team = await new Person(panel).signIn('leo');
  await Promise.all([owner.open(), team.open()]);
});

afterAll(async () => {
  owner?.leave();
  team?.leave();
  await panel?.stop();
  if (api?.exitCode === null) {
    api.kill('SIGTERM');
    await once(api, 'exit');
  }
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

/** The page asks again until there is an answer. */
const connect = (body = {}) =>
  eventually(async () => {
    const found = await owner.get('connection/connect', { body });
    expect(found.state).not.toBe('waiting');
    return found;
  }, 20_000);

it('does not start with the global key of the real API', async () => {
  const start = startPanel({ YAPYETI_URL: API, INSTANCE, INSTANCE_KEY: GLOBAL_API_KEY });
  await expect(start).rejects.toThrow('INSTANCE_KEY is the global key');
});

it('an owner links WhatsApp with the QR or with a code, and the team cannot', async () => {
  await owner.event('status', ({ yapyeti, whatsapp }) => yapyeti === 'ok' && whatsapp !== 'connected');
  expect(await team.get('connection/connect', { body: {} })).toEqual({ status: 403, error: 'ownerOnly' });

  const { state, qr } = await connect();
  expect(state).toBe('qr');
  expect(Buffer.from(qr.split(',')[1], 'base64').subarray(1, 4).toString()).toBe('PNG');
  // With the QR on the screen, a code; another one for another number; and the QR again.
  const code = await connect({ number: '15550100000' });
  expect(code).toEqual({ status: 200, state: 'code', code: expect.stringMatching(/^[A-Z\d]{8}$/) });
  expect(await connect({ number: '15550100000' })).toEqual(code);
  expect((await connect({ number: '15550100009' })).code).not.toBe(code.code);
  expect((await connect()).state).toBe('qr');

  await whatsapp('link', {});
  for (const person of [owner, team]) await person.event('status', ({ whatsapp }) => whatsapp === 'connected');
  expect(await connect()).toEqual({ status: 200, state: 'connected' });
  expect(team.said).not.toContain('data:image');
});

it('a message that arrives is on every page in seconds, and the answer goes out once', async () => {
  const before = Date.now();
  await anaWrites('IN1', { conversation: 'Do you open on <b>Sunday</b>?' });
  const { chatId, message } = await team.event('message', (data) => data.message.ref === 'IN1');
  expect(Date.now() - before).toBeLessThan(5_000);
  expect(message).toMatchObject({ type: 'text', text: 'Do you open on <b>Sunday</b>?', isMine: false });

  const { chats } = await team.get('chats');
  expect(chats).toMatchObject([{ id: chatId, name: 'Ana', number: NUMBER, isGroup: false }]);

  const id = crypto.randomUUID();
  const body = { id, text: 'We do, from ten' };
  expect(await team.get(`chats/${chatId}/messages`, { body })).toMatchObject({
    status: 202,
    state: 'sending',
    by: 'leo',
  });
  const { ref } = await owner.event('send', (send) => send.id === id && send.state === 'sent');
  const sent = (await whatsapp('sent')).filter((node: any) => node.tag === 'message' && node.attrs.id === ref);
  expect(sent).toHaveLength(1);
  expect(sent[0].attrs.to).toBe(ANA);

  expect((await owner.event('message', (data) => data.message.ref === ref)).chatId).toBe(chatId);
  // The phone of Ana has it, and then she reads it.
  await whatsapp('emit', {
    event: 'messages.update',
    data: [{ key: { remoteJid: ANA_HIDDEN, fromMe: true, id: ref }, update: { status: 4 } }],
  });
  await owner.event('message', (data) => data.message.ref === ref && data.message.state === 'read');

  // The chat is one, although the answer and the question are of two addresses.
  const { messages, sends } = await owner.get(`chats/${chatId}/messages`);
  expect(messages.map((one: any) => one.ref)).toEqual([ref, 'IN1']);
  expect(sends).toMatchObject([{ id, state: 'sent', ref }]);
}, 90_000);

it('shows a photo and a voice note that arrive', async () => {
  // WhatsApp keeps the files of who sends them, so the account sends them first.
  const sent = async (route: string, file: object) =>
    (await call(`message/${route}/${INSTANCE}`, { number: NUMBER, ...file }, key)).key.id;
  const photo = await sent('sendMedia', { mediatype: 'image', media: PIXEL.toString('base64') });
  const note = await sent('sendWhatsAppAudio', { audio: sound().toString('base64') });
  const stored = async (id: string) => {
    const { messages } = await call(`chat/findMessages/${INSTANCE}`, { where: { key: { id } } }, key);
    return messages.records[0].message;
  };
  await anaWrites('PHOTO', { imageMessage: { ...(await stored(photo)).imageMessage, caption: 'Is it this one?' } });
  await anaWrites('NOTE', { audioMessage: (await stored(note)).audioMessage });

  const file = async (ref: string, as = '') => {
    const { chatId, message } = await owner.event('message', (data) => data.message.ref === ref);
    const res = await owner.ask(`chats/${chatId}/files/${message.id}${as}`);
    return {
      message,
      status: res.status,
      type: res.headers.get('content-type'),
      bytes: Buffer.from(await res.arrayBuffer()),
    };
  };
  const seen = await file('PHOTO');
  expect(seen.message).toMatchObject({ type: 'photo', text: 'Is it this one?', file: { canShow: true } });
  // YapYeti turns what it sends into JPEG.
  const { base64 } = await call(
    `chat/getBase64FromMediaMessage/${INSTANCE}`,
    { message: { key: { id: 'PHOTO' } } },
    key,
  );
  expect(seen).toMatchObject({ status: 200, type: 'image/jpeg' });
  expect(seen.bytes.equals(Buffer.from(base64, 'base64'))).toBe(true);
  const heard = await file('NOTE');
  expect(heard.message).toMatchObject({ type: 'voice', file: { canShow: true, seconds: expect.any(Number) } });
  expect(heard).toMatchObject({ status: 200, type: 'audio/ogg' });
  expect(await file('NOTE', '?as=mp4')).toMatchObject({ status: 200, type: 'audio/mp4' });
}, 90_000);

it('gives a group its own name, and never the one of whoever writes in it', async () => {
  const group = '120363000000000001@g.us';
  const inGroup = { remoteJid: group, remoteJidAlt: undefined, participant: ANA_HIDDEN, participantAlt: ANA };
  await anaWrites('GROUP1', { conversation: 'Who has the book?' }, inGroup);
  const { chatId, message } = await owner.event('message', (data) => data.message.ref === 'GROUP1');
  expect(message.author).toEqual({ name: 'Ana', number: NUMBER });
  const { chats } = await owner.get('chats');
  const [found] = chats.filter(({ id }: any) => id === chatId);
  expect([found.isGroup, found.name]).toEqual([true, undefined]);

  // As WhatsApp says all the groups when it connects.
  await whatsapp('emit', {
    event: 'groups.update',
    data: [{ id: group, subject: 'Reading club', participants: [{ id: ANA_HIDDEN }] }],
  });
  await anaWrites('GROUP2', { conversation: 'I have it' }, inGroup);
  await owner.event('chat', ({ id, name }) => id === chatId && name === 'Reading club');
}, 60_000);

it('says each limit of the sends with its name, and when it can be sent', async () => {
  const { chatId } = await owner.event('message');
  let number = 0;
  const send = async (limits: object) => {
    await call(
      `settings/sendLimits/${INSTANCE}`,
      { perMinute: 60, perDay: 2_000, unknownPerDay: 100, typingMs: 1, ...limits },
      key,
    );
    const id = `limited-send-of-owner-${++number}`;
    await owner.get(`chats/${chatId}/messages`, { body: { id, text: 'one more' } });
    return owner.event('send', (one) => one.id === id && one.state !== 'sending');
  };
  const minute = await send({ perMinute: 1 });
  expect(minute).toMatchObject({ state: 'notSent', error: 'minuteLimit' });
  expect(minute.retryAt - Date.now()).toBeLessThanOrEqual(61_000);
  expect(minute.retryAt).toBeGreaterThan(Date.now() - 5_000);
  expect(await send({ perDay: 1 })).toMatchObject({ state: 'notSent', error: 'dayLimit' });
  expect(await send({})).toMatchObject({ state: 'sent' });

  // Somebody who never wrote to the account, and whom the phone wrote to.
  await whatsapp('emit', {
    event: 'messages.upsert',
    data: {
      type: 'append',
      messages: [
        {
          key: { remoteJid: '15550100077@s.whatsapp.net', fromMe: true, id: 'OUT1' },
          message: { conversation: 'From the phone' },
          messageTimestamp: Math.floor(Date.now() / 1_000),
        },
      ],
    },
  });
  const stranger = await owner.event('message', (data) => data.message.ref === 'OUT1');
  await call(`settings/sendLimits/${INSTANCE}`, { perMinute: 60, perDay: 2_000, unknownPerDay: 0, typingMs: 1 }, key);
  await owner.get(`chats/${stranger.chatId}/messages`, { body: { id: 'send-to-a-stranger-01', text: 'hello' } });
  expect(await owner.event('send', ({ id }) => id === 'send-to-a-stranger-01')).toMatchObject({
    state: 'notSent',
    error: 'strangersLimit',
  });

  // As after a warning of WhatsApp. The first one who sends learns it, and then all of them.
  const database = databaseClient(DATABASE_URI);
  await database.connect();
  await database.query(`UPDATE "Instance" SET "sendStop" = '429'`);
  await database.end();
  expect(await send({})).toMatchObject({ state: 'notSent', error: 'stopped' });
  await team.event('status', ({ sending }) => sending === 'stopped');
  const body = { id: 'send-while-stopped-01', text: 'hello' };
  expect(await team.get(`chats/${chatId}/messages`, { body })).toEqual({ status: 409, error: 'stopped' });
}, 90_000);

it('never gave the key to anybody, nor wrote it or the messages in the log', async () => {
  const said = [owner.said, team.said, ...panel.logs].join('\n');
  expect(said).toContain('Is it this one?');
  for (const secret of [key, GLOBAL_API_KEY, PASSWORD]) expect(said).not.toContain(secret);
  expect(said).not.toMatch(/mediaKey|directPath|messageSecret|jpegThumbnail|mmg\.whatsapp/);
  expect(panel.logs.join('\n')).not.toMatch(/Sunday|Ana|1555010/);
  expect(ORIGIN).toMatch(/^https:/);
});
