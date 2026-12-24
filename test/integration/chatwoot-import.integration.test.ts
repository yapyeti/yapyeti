import { afterAll, beforeAll, expect, it, vi } from 'vitest';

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

const schema = `chatwoot_${uniqueSuffix()}`;
const db = databaseClient();
const jid = '1000@s.whatsapp.net';

const ROWS = `
  INSERT INTO access_tokens VALUES ('User', 1, 'token-1');
  INSERT INTO account_users VALUES (1, 1);
  INSERT INTO inboxes VALUES (1, 1), (3, 1), (2, 2);
  INSERT INTO messages VALUES (10, 1, 'own', 1, now(), now()), (20, 2, 'foreign', 1, now(), now());`;

const count = async (table: string, where = 'true') =>
  (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).rows[0].n;
const run = (provider: object) => {
  const instance = { instanceName: 'cw' };
  chatwootImport.addHistoryContacts(instance, [{ remoteJid: jid, pushName: "O'Hara" }] as any);
  return chatwootImport.importHistoryContacts(instance, provider);
};
const provider = { token: 'token-1', accountId: '1', nameInbox: 'inbox' };
const importMessages = async (ids: string[], inboxId = 1) => {
  const instance = { instanceName: 'cw' };
  chatwootImport.addHistoryMessages(
    instance,
    ids.map((id, index) => ({
      key: { id, remoteJid: '2000@s.whatsapp.net', fromMe: false },
      message: { conversation: `text of ${id}` },
      messageTimestamp: 1_700_000_000 + index,
    })) as any,
  );
  const service = {
    getConversationMessage: (message: any) => message.conversation,
    addressOf: async (_instance: unknown, key: any) => ({ phone: key.remoteJid, lid: null }),
  };
  const result = await chatwootImport.importHistoryMessages(
    instance,
    service as any,
    { id: inboxId } as any,
    provider as any,
  );
  return result?.imported;
};

beforeAll(async () => {
  await db.connect();
  await db.query(`CREATE SCHEMA ${schema}`);
  await db.query(`SET search_path TO ${schema}`);
  await db.query(CHATWOOT_TABLES);
  await db.query(ROWS);
  connection.client = db;
});

afterAll(async () => {
  await db.query(`DROP SCHEMA ${schema} CASCADE`);
  await db.end();
});

it('imports contacts and treats the inbox name as plain text', async () => {
  const nameInbox = "x'); DELETE FROM messages; --";
  expect(await run({ token: 'token-1', accountId: '1', nameInbox })).toBe(1);

  expect(await count('messages')).toBe(2);
  expect((await db.query('SELECT title FROM labels')).rows).toEqual([{ title: nameInbox }]);
  expect(await count('contacts', 'account_id = 1')).toBe(1);
  expect(await count('taggings', 'taggable_id IS NOT NULL')).toBe(1);
});

it('writes nothing in an account that the token does not belong to', async () => {
  await run({ token: 'token-1', accountId: '2', nameInbox: 'inbox' });
  expect(await count('contacts', 'account_id = 2')).toBe(0);
  expect(await count('labels', 'account_id = 2')).toBe(0);
});

it('marks only messages of its own account', async () => {
  const provider = { token: 'token-1', accountId: '1' };
  await chatwootImport.updateMessageSourceID(10, 'A', provider);
  await chatwootImport.updateMessageSourceID(20, 'B', provider);
  await chatwootImport.updateMessageSourceID(20, 'B', { ...provider, accountId: '2' });
  expect((await db.query('SELECT source_id FROM messages ORDER BY id')).rows).toEqual([
    { source_id: 'WAID:A' },
    { source_id: 'foreign' },
  ]);
});

it('writes nothing with a contact or an inbox of another account', async () => {
  await db.query(
    `INSERT INTO contacts (id, name, identifier, account_id) VALUES (901, 'own', 'own', 1), (902, 'foreign', 'foreign', 2)`,
  );
  const uri = { IMPORT: { DATABASE: { CONNECTION: { URI: 'configured' } } } };
  const service: any = new ChatwootService({} as any, { get: () => uri } as any, {} as any, {} as any);
  service.provider = provider;

  expect(await service.addLabelToContact('a label', 902)).toBe(false);
  expect(await count('tags', `name = 'a label'`)).toBe(0);
  expect(await count('taggings', 'taggable_id = 902')).toBe(0);
  expect(await service.addLabelToContact('a label', 901)).toBe(true);
  expect(await count('taggings', 'taggable_id = 901')).toBe(1);

  // A label that the contact already has is not counted again.
  expect(await service.addLabelToContact('a label', 901)).toBe(true);
  expect(await count('taggings', 'taggable_id = 901')).toBe(1);
  expect(await count('tags', `name = 'a label' AND taggings_count = 1`)).toBe(1);

  await importMessages(['F-1'], 2);
  expect(await count('messages', 'inbox_id = 2')).toBe(0);
  expect(await count('contact_inboxes', 'inbox_id = 2')).toBe(0);
  expect(await count('conversations', 'inbox_id = 2')).toBe(0);
  expect(await importMessages(['F-1'], 1)).toBe(1);
  expect(await count('messages', `inbox_id = 1 AND content = 'text of F-1'`)).toBe(1);
});

it('imports each message once, whatever other accounts and inboxes hold', async () => {
  await db.query(
    `INSERT INTO messages (account_id, inbox_id, source_id) VALUES (2, 2, 'WAID:H-1'), (1, 3, 'WAID:H-2')`,
  );
  expect(await importMessages(['H-1', 'H-2'])).toBe(2);
  expect(await importMessages(['H-1', 'H-2', 'H-3'])).toBe(1);
  for (const id of ['H-1', 'H-2', 'H-3'])
    expect(await count('messages', `inbox_id = 1 AND source_id = 'WAID:${id}'`)).toBe(1);
});

it('imports once what an import that never finished had left', async () => {
  const instance = { instanceName: 'cw' };
  const key = { id: 'LEFT-1', remoteJid: '2000@s.whatsapp.net', fromMe: false };
  const left = { key, message: { conversation: 'text of LEFT-1' }, messageTimestamp: 1_700_000_000 };
  chatwootImport.addHistoryMessages(instance, [left] as any);
  expect(await importMessages(['LEFT-1', 'LEFT-2'])).toBe(2);
  expect(await count('messages', `source_id = 'WAID:LEFT-1'`)).toBe(1);
});

it('fills the name and the phone of a contact, and keeps the ones an agent wrote', async () => {
  const contacts = [
    ['3001', 'Company Ltd', '+999'],
    ['3002', '3002', null],
    ['3003', '+3003', ''],
    ['3004', '', '+3004'],
    ['3005', null, '+3005'],
  ];
  for (const [number, name, phone] of contacts)
    await db.query('INSERT INTO contacts (identifier, name, phone_number, account_id) VALUES ($1, $2, $3, 1)', [
      `${number}@s.whatsapp.net`,
      name,
      phone,
    ]);

  chatwootImport.addHistoryContacts(
    { instanceName: 'cw' },
    contacts.map(([number]) => ({ remoteJid: `${number}@s.whatsapp.net`, pushName: `WhatsApp ${number}` })) as any,
  );
  await chatwootImport.importHistoryContacts({ instanceName: 'cw' }, provider as any);

  const { rows } = await db.query(
    `SELECT name, phone_number FROM contacts WHERE identifier LIKE '300%' ORDER BY identifier`,
  );
  expect(rows).toEqual([
    { name: 'Company Ltd', phone_number: '+999' },
    { name: 'WhatsApp 3002', phone_number: '+3002' },
    { name: 'WhatsApp 3003', phone_number: '+3003' },
    { name: 'WhatsApp 3004', phone_number: '+3004' },
    { name: 'WhatsApp 3005', phone_number: '+3005' },
  ]);
});
