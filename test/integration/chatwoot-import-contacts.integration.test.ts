import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const connection = vi.hoisted(() => ({ client: null as any }));
vi.mock('@api/server.module', () => ({}));
vi.mock('@api/integrations/chatbot/chatwoot/libs/postgres.client', () => ({
  postgresClient: { getChatwootConnection: () => connection.client },
}));

import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { chatwootImport } from '@api/integrations/chatbot/chatwoot/utils/chatwoot-import-helper';

import { CHATWOOT_TABLES } from '../support/chatwoot-tables';
import { uniqueSuffix } from './client';
import { databaseClient } from './env';

/** Who gets into Chatwoot with the import, and in which conversation. Each test has its own account and inbox. */
const schema = `chatwoot_contacts_${uniqueSuffix()}`;
const db = databaseClient();
const instance = { instanceName: 'cw', instanceId: 'id' };
const phone = (number: string) => `${number}@s.whatsapp.net`;

let account = 0;
let ignoreJids: string[];
let service: any;
/** The numbers that WhatsApp has given to this instance for each LID. */
let mapping: Record<string, string>;
/** The LIDs that WhatsApp was asked about, in order. */
let lookups: string[];
let notices: string[];

const provider = () => ({ token: `token-${account}`, accountId: String(account), nameInbox: 'inbox', ignoreJids });
const rows = async (sql: string, params: unknown[] = [account]) => (await db.query(sql, params)).rows;
const contacts = () => rows('SELECT identifier, phone_number FROM contacts WHERE account_id = $1 ORDER BY identifier');
const conversations = async () => (await rows('SELECT id FROM conversations WHERE account_id = $1')).length;
/** The texts of the conversation of each contact, by its identifier. */
const texts = async () => {
  const found = await rows(
    `SELECT c.identifier, m.content FROM messages m JOIN conversations con ON con.id = m.conversation_id
       JOIN contacts c ON c.id = con.contact_id WHERE m.account_id = $1 ORDER BY m.created_at, m.id`,
  );
  const all: Record<string, string[]> = {};
  for (const { identifier, content } of found) (all[identifier] ??= []).push(content);
  return all;
};

/** A contact that is in Chatwoot already, with a conversation in the inbox unless it is said. */
const known = async (identifier: string | null, phoneNumber: string | null, withConversation = true) => {
  const add = async (sql: string, params: unknown[]) => (await db.query(`${sql} RETURNING id`, params)).rows[0].id;
  const contact = await add(
    'INSERT INTO contacts (name, identifier, phone_number, account_id) VALUES ($1, $1, $2, $3)',
    [identifier, phoneNumber, account],
  );
  if (!withConversation) return;
  const inbox = await add('INSERT INTO contact_inboxes (contact_id, inbox_id) VALUES ($1, $2)', [contact, account]);
  await add('INSERT INTO conversations (account_id, inbox_id, contact_id, contact_inbox_id) VALUES ($1, $1, $2, $3)', [
    account,
    contact,
    inbox,
  ]);
};

let messages = 0;
const message = (remoteJid: string, text: string | null, key = {}) => ({
  key: { id: `M-${++messages}`, remoteJid, fromMe: false, ...key },
  message: text === null ? { protocolMessage: {} } : { conversation: text },
  messageTimestamp: 1_700_000_000 + messages,
});
const importMessages = async (list: object[]) => {
  chatwootImport.addHistoryMessages(instance, list as any);
  const contactsImport = vi.spyOn(chatwootImport, 'importHistoryContacts');
  await service.importHistoryMessages(instance);
  // It goes on with the contacts without waiting for them.
  await contactsImport.mock.results.at(-1)?.value;
  contactsImport.mockRestore();
};
const importContacts = async (list: Array<{ remoteJid: string; pushName: string }>) => {
  service.addHistoryContacts(instance, list);
  await chatwootImport.importHistoryContacts(instance, provider() as any);
};

beforeAll(async () => {
  await db.connect();
  await db.query(`CREATE SCHEMA ${schema}`);
  await db.query(`SET search_path TO ${schema}`);
  await db.query(CHATWOOT_TABLES);
  connection.client = db;
});

afterAll(async () => {
  await db.query(`DROP SCHEMA ${schema} CASCADE`);
  await db.end();
});

beforeEach(async () => {
  account += 1;
  ignoreJids = [];
  mapping = {};
  notices = [];
  await db.query(`INSERT INTO access_tokens VALUES ('User', $1, $2)`, [account, `token-${account}`]);
  await db.query('INSERT INTO account_users VALUES ($1, $1)', [account]);
  await db.query('INSERT INTO inboxes VALUES ($1, $1)', [account]);

  lookups = [];
  const lidMapping = { getPNForLID: async (lid: string) => (lookups.push(lid), mapping[lid] ?? null) };
  const waInstance = { wuid: phone('1'), client: { signalRepository: { lidMapping } }, clearCacheChatwoot: vi.fn() };
  const uri = { IMPORT: { DATABASE: { CONNECTION: { URI: 'configured' } } } };
  service = new ChatwootService(
    { waInstances: { cw: waInstance } } as any,
    { get: () => uri } as any,
    {} as any,
    {} as any,
  );
  service.clientCw = async function () {
    this.provider = provider();
    return {};
  };
  service.getInbox = async () => ({ id: account });
  service.createBotMessage = async (_instance: unknown, text: string) => void notices.push(text);
  service.updateContactAvatarInRecentConversations = async () => undefined;
});

it('brings a new contact also when the inbox has a group, which has no phone', async () => {
  await known('1-2@g.us', null);
  await importMessages([message(phone('4001'), 'hello')]);
  expect(await texts()).toEqual({ [phone('4001')]: ['hello'] });
});

it.each([
  ['their number', () => [phone('4001')]],
  ['every contact', () => ['@s.whatsapp.net']],
])('never brings who is excluded by %s, whichever address they write from', async (_how, excluded) => {
  ignoreJids = excluded();
  mapping['701@lid'] = '4001:3@s.whatsapp.net';
  await importMessages([
    message(phone('4001'), 'private'),
    message('701@lid', 'private with its number', { remoteJidAlt: phone('4001') }),
    message('701@lid', 'private'),
  ]);
  await importContacts([
    { remoteJid: phone('4001'), pushName: 'Ana' },
    { remoteJid: '701@lid', pushName: 'Ana' },
  ]);
  expect(await contacts()).toEqual([]);
  expect(await conversations()).toBe(0);
});

it('brings no excluded group with the contacts', async () => {
  ignoreJids = ['@g.us'];
  await importContacts([
    { remoteJid: '1-2@g.us', pushName: 'Family' },
    { remoteJid: phone('4001'), pushName: 'Ana' },
  ]);
  expect(await contacts()).toEqual([{ identifier: phone('4001'), phone_number: '+4001' }]);
});

it('knows by its number who writes from a LID', async () => {
  mapping['702@lid'] = '4002:7@s.whatsapp.net';
  await importMessages([
    message('701@lid', 'one', { remoteJidAlt: phone('4001') }),
    message(phone('4001'), 'two'),
    message('702@lid', 'three'),
  ]);
  expect(await texts()).toEqual({ [phone('4001')]: ['one', 'two'], [phone('4002')]: ['three'] });
  expect(await conversations()).toBe(2);
});

it('does not take the number of the account for the one of the contact in an own message', async () => {
  await importMessages([message('701@lid', 'mine', { fromMe: true, remoteJidAlt: phone('1') })]);
  expect(await contacts()).toEqual([]);
});

it('never makes a phone of a LID or a channel: it is the contact that Chatwoot has, or nobody', async () => {
  await known('701@lid', null);
  await importMessages([message('701@lid', 'known'), message('702@lid', 'unknown'), message('9@newsletter', 'post')]);
  expect(await contacts()).toEqual([{ identifier: '701@lid', phone_number: null }]);
  expect(await texts()).toEqual({ '701@lid': ['known'] });
  expect(await conversations()).toBe(1);
});

it('goes on in the conversation of a LID when the number comes at last', async () => {
  await known('701@lid', null);
  await importMessages([
    message('701@lid', 'one', { remoteJidAlt: phone('4001') }),
    message(phone('4001'), 'two', { remoteJidAlt: '701@lid' }),
  ]);
  expect(await texts()).toEqual({ '701@lid': ['one', 'two'] });
  expect(await conversations()).toBe(1);
});

it('imports the contacts of a LID with their number, or without any', async () => {
  mapping['701@lid'] = '4001:0@s.whatsapp.net';
  mapping['703@lid'] = phone('4003');
  await known('703@lid', null);
  await importContacts([
    { remoteJid: '701@lid', pushName: '701' },
    { remoteJid: phone('4001'), pushName: 'Ana' },
    { remoteJid: '702@lid', pushName: 'Eva' },
    { remoteJid: '703@lid', pushName: 'Leo' },
    { remoteJid: phone('4003'), pushName: 'Leo' },
  ]);
  expect(await contacts()).toEqual([
    { identifier: phone('4001'), phone_number: '+4001' },
    { identifier: '702@lid', phone_number: null },
    { identifier: '703@lid', phone_number: '+4003' },
  ]);
  expect(
    await rows('SELECT name FROM contacts WHERE account_id = $1 AND phone_number = $2', [account, '+4001']),
  ).toEqual([{ name: 'Ana' }]);
});

it.each([['+999'], [null]])(
  'finds the conversation of a contact whose phone an agent left as %s',
  async (phoneNumber) => {
    await known(phone('4001'), phoneNumber);
    for (const text of ['one', 'two']) await importMessages([message(phone('4001'), text)]);
    expect(await texts()).toEqual({ [phone('4001')]: ['one', 'two'] });
    expect(await conversations()).toBe(1);
    expect(await contacts()).toEqual([{ identifier: phone('4001'), phone_number: phoneNumber }]);
  },
);

it.each([
  ['only by their LID', '701@lid', null, '701@lid'],
  ['by their LID, taken for a phone', '701@lid', '+701', '701@lid'],
  ['only by the phone that an agent wrote', null, '+4001', phone('4001')],
  ['by a name of another system', 'CRM-1', '+4001', 'CRM-1'],
])('goes on with the contact that Chatwoot knows %s', async (_how, identifier, phoneNumber, after) => {
  mapping['701@lid'] = phone('4001');
  await known(identifier, phoneNumber);
  await importMessages([message(phone('4001'), 'hello')]);
  await importContacts([{ remoteJid: phone('4001'), pushName: 'Ana' }]);
  expect(await contacts()).toEqual([{ identifier: after, phone_number: '+4001' }]);
  expect(await texts()).toEqual({ [after]: ['hello'] });
  expect(await conversations()).toBe(1);
});

it('goes on with the contact of a LID to which an agent gave another phone', async () => {
  mapping['701@lid'] = phone('4001');
  await known('701@lid', '+999');
  await importMessages([message(phone('4001'), 'hello')]);
  await importContacts([{ remoteJid: phone('4001'), pushName: 'Ana' }]);
  expect(await contacts()).toEqual([{ identifier: '701@lid', phone_number: '+999' }]);
  expect(await texts()).toEqual({ '701@lid': ['hello'] });
});

it('imports the contact of a number although an agent gave this phone to another one', async () => {
  await known(phone('4002'), '+4001');
  await importContacts([{ remoteJid: phone('4001'), pushName: 'Ana' }]);
  // Chatwoot takes a phone only once in an account.
  expect(await contacts()).toEqual([
    { identifier: phone('4001'), phone_number: null },
    { identifier: phone('4002'), phone_number: '+4001' },
  ]);
});

it('gives no phone that another contact has to who writes, nor to a contact known by its LID', async () => {
  mapping['701@lid'] = phone('4001');
  await known('701@lid', null);
  await known('799@lid', '+4001');
  await known(phone('4009'), '+4002');
  await importMessages([message(phone('4002'), 'hello')]);
  await importContacts([
    { remoteJid: '701@lid', pushName: 'Ana' },
    { remoteJid: phone('4002'), pushName: 'Eva' },
  ]);
  expect(await contacts()).toEqual([
    { identifier: phone('4002'), phone_number: null },
    { identifier: phone('4009'), phone_number: '+4002' },
    { identifier: '701@lid', phone_number: null },
    { identifier: '799@lid', phone_number: '+4001' },
  ]);
  expect(await texts()).toEqual({ [phone('4002')]: ['hello'] });
});

it('does not write in the conversation of another number to which an agent gave this phone', async () => {
  await known(phone('4002'), '+4001');
  await importMessages([message(phone('4001'), 'private')]);
  expect(await texts()).toEqual({ [phone('4001')]: ['private'] });
});

it('writes to the contact of the number, before one with a conversation to which an agent gave this phone', async () => {
  await known('799@lid', '+4001');
  await known(phone('4001'), null, false);
  await importMessages([message(phone('4001'), 'private')]);
  expect(await texts()).toEqual({ [phone('4001')]: ['private'] });
});

it('does not take the contact of another LID that has this phone', async () => {
  await known('799@lid', '+4001');
  await importMessages([message('701@lid', 'private', { remoteJidAlt: phone('4001') })]);
  await importContacts([{ remoteJid: phone('4001'), pushName: 'Ana' }]);
  expect(await texts()).toEqual({ [phone('4001')]: ['private'] });
});

it('does not take the contact of a LID whose number is another one, although it has this phone', async () => {
  mapping['799@lid'] = phone('4009');
  await known('799@lid', '+4001');
  await importMessages([message(phone('4001'), 'private')]);
  expect(await texts()).toEqual({ [phone('4001')]: ['private'] });

  await known('798@lid', '+4002');
  mapping['798@lid'] = phone('4008');
  await importContacts([{ remoteJid: phone('4002'), pushName: 'Eva' }]);
  expect((await contacts()).map(({ identifier }) => identifier)).toEqual([
    phone('4001'),
    phone('4002'),
    '798@lid',
    '799@lid',
  ]);
});

it.each([
  ['+5511987654321', '551187654321'],
  ['+551187654321', '5511987654321'],
])('goes on with the contact created by hand as %s when WhatsApp says %s', async (written, number) => {
  await known(null, written);
  await importMessages([message(phone(number), 'hello')]);
  await importContacts([{ remoteJid: phone(number), pushName: 'Ana' }]);
  expect(await contacts()).toEqual([{ identifier: phone(number), phone_number: written }]);
  expect(await conversations()).toBe(1);
});

it('asks once for each LID in one import, and for none when no number comes', async () => {
  await known('799@lid', null);
  await importContacts([{ remoteJid: '1-2@g.us', pushName: 'Family' }]);
  expect(lookups).toEqual([]);

  await importContacts([
    { remoteJid: '701@lid', pushName: 'Ana' },
    { remoteJid: phone('4002'), pushName: 'Eva' },
  ]);
  expect(lookups.sort()).toEqual(['701@lid', '799@lid']);

  lookups = [];
  const own = { fromMe: true, remoteJidAlt: phone('1') };
  await importMessages([
    message('701@lid', 'one'),
    message('701@lid', 'two', own),
    message('701@lid', 'three', own),
    message(phone('4003'), 'four'),
  ]);
  expect(lookups.sort()).toEqual(['701@lid', '799@lid']);
});

it('leaves few empty conversations when the database fails in the middle', async () => {
  let inserts = 0;
  connection.client = {
    query: (sql: string, params: unknown[]) =>
      /INSERT INTO messages/.test(sql) && ++inserts > 1
        ? Promise.reject(new Error('connection lost'))
        : db.query(sql, params),
  };
  try {
    await importMessages(Array.from({ length: 4500 }, (_, i) => message(phone(`5${10_000 + i}`), 'hello')));
  } finally {
    connection.client = db;
  }
  const [{ count }] = await rows(
    'SELECT count(*)::int FROM conversations c WHERE account_id = $1 AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)',
  );
  expect(Object.keys(await texts()).length).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(200);
});

it('imports a chat with more messages than a call takes arguments', async () => {
  await importMessages(Array.from({ length: 130_000 }, () => message(phone('4001'), 'a')));
  const [{ count }] = await rows('SELECT count(*)::int FROM messages WHERE account_id = $1');
  expect(count).toBe(130_000);
});

it('finds the contact in the other way to write the same number', async () => {
  await known(phone('551187654321'), '+5511987654321');
  await importMessages([message(phone('5511987654321'), 'hello')]);
  expect(await texts()).toEqual({ [phone('551187654321')]: ['hello'] });
});

it('never brings who is excluded by their LID when they come by their number', async () => {
  ignoreJids = ['701@lid'];
  mapping['701@lid'] = phone('4001');
  await importMessages([message(phone('4001'), 'private')]);
  await importContacts([{ remoteJid: phone('4001'), pushName: 'Ana' }]);
  expect(await contacts()).toEqual([]);
});

it('never brings who is excluded by their LID when only a later message says their number', async () => {
  ignoreJids = ['701@lid'];
  await importMessages([
    message('701@lid', 'private'),
    message('701@lid', 'private with its number', { remoteJidAlt: phone('4001') }),
    message(phone('4001'), 'private'),
  ]);
  expect(await contacts()).toEqual([]);
});

it('brings every message when one has a character that the database refuses', async () => {
  await importMessages([message(phone('4001'), 'a\0b'), message(phone('4002'), 'hello')]);
  expect(await texts()).toEqual({ [phone('4001')]: ['ab'], [phone('4002')]: ['hello'] });
  await importContacts([{ remoteJid: phone('4003'), pushName: 'A\0na' }]);
  expect(await rows("SELECT name FROM contacts WHERE account_id = $1 AND phone_number = '+4003'")).toEqual([
    { name: 'Ana' },
  ]);
});

it('opens no conversation for messages that have nothing to show', async () => {
  await importMessages([message(phone('4001'), null)]);
  expect(await contacts()).toEqual([]);
  expect(await conversations()).toBe(0);
});

it('says how many messages came in and how many were left out, without the ones that were there', async () => {
  ignoreJids = [phone('4009')];
  const there = message(phone('4001'), 'there');
  await importMessages([there]);
  notices.length = 0;

  await importMessages([
    there,
    message(phone('4001'), 'new'),
    message(phone('4009'), 'private'),
    message('702@lid', 'unknown'),
    message(phone('4002'), null),
  ]);
  expect(notices.at(-1)).toMatch(/\b1 messages? imported/);
  expect(notices.at(-1)).toMatch(/\b3 left out/);
});

it('leaves everything as it was when the same comes again', async () => {
  ignoreJids = [phone('4009')];
  await known('1-2@g.us', null);
  await known(phone('4003'), '+999');
  await known('705@lid', null);
  const all = () => [
    message(phone('4001'), 'new contact', { id: 'A' }),
    message(phone('4003'), 'edited contact', { id: 'B' }),
    message('705@lid', 'known LID', { id: 'C' }),
    message('706@lid', 'unknown LID', { id: 'D' }),
    message('709@lid', 'private', { id: 'E', remoteJidAlt: phone('4009') }),
    message(phone('4004'), null, { id: 'F' }),
  ];
  const state = async () => ({
    contacts: await contacts(),
    conversations: await conversations(),
    texts: await texts(),
  });

  await importMessages(all());
  const first = await state();
  expect(first.texts).toEqual({
    [phone('4001')]: ['new contact'],
    [phone('4003')]: ['edited contact'],
    '705@lid': ['known LID'],
  });
  expect(first.conversations).toBe(4);

  await importMessages(all());
  expect(await state()).toEqual(first);
});

it('counts each contact once in its label, in several batches and when imported again', async () => {
  const label = async () => {
    const [counted] = await rows("SELECT taggings_count AS n FROM tags WHERE name = 'inbox'", []);
    const [given] = await rows('SELECT count(*)::int AS n FROM taggings', []);
    return { counted: counted?.n ?? 0, given: given.n };
  };
  const before = await label();
  const people = Array.from({ length: 3001 }, (_, n) => ({ remoteJid: phone(`${50_000 + n}`), pushName: 'Ana' }));
  for (let time = 0; time < 2; time++) {
    await importContacts(people);
    const after = await label();
    expect(after.given - before.given).toBe(3001);
    expect(after.counted - before.counted).toBe(3001);
  }
});
