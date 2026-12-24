// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

import axios from 'axios';
import { proto } from 'baileys';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const chatwootRequest = vi.hoisted(() => vi.fn());

vi.mock('@figuro/chatwoot-sdk/dist/core/request', () => ({ request: chatwootRequest }));
vi.mock('@api/server.module', () => ({}));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { postgresClient } from '@api/integrations/chatbot/chatwoot/libs/postgres.client';
import { isIgnoredJid } from '@api/integrations/chatbot/chatwoot/utils/chat-address';
import { chatwootImport } from '@api/integrations/chatbot/chatwoot/utils/chatwoot-import-helper';
import { ConfigService, configService } from '@config/env.config';
import { makeProxyAgent } from '@utils/makeProxyAgent';
import sharp from 'sharp';

import { ordered } from '../support/ordered';
import { recordingProxy, withoutInternet } from '../support/recording-proxy';

const instance = { instanceName: 'cw-test', instanceId: 'instance-id' };
const lid = '123456789012345@lid';
const phoneJid = ['5511', '900000004@s.whatsapp.net'].join('');
const provider = { accountId: 1, url: 'http://chatwoot.local', token: 'token', nameInbox: 'evolution' };

function memoryCache() {
  const store = new Map<string, unknown>();
  return {
    has: vi.fn(async (key: string) => store.has(key)),
    get: vi.fn(async (key: string) => store.get(key)),
    set: vi.fn(async (key: string, value: unknown) => void store.set(key, value)),
    delete: vi.fn(async (key: string) => void store.delete(key)),
  };
}

function fakeClient() {
  return {
    contacts: {
      search: vi.fn(async () => ({ payload: [] })),
      create: vi.fn(async ({ data }: any) => ({ id: 9, ...data })),
      update: vi.fn(async ({ id, data }: any) => ({ id, ...data })),
      listConversations: vi.fn(async () => ({ payload: [] })),
    },
    conversations: {
      create: vi.fn(async () => ({ id: 99 })),
      filter: vi.fn(async () => ({ payload: [] })),
      get: vi.fn(),
    },
  };
}

function buildService() {
  const client = fakeClient();
  const waInstance = { profilePicture: vi.fn(async () => ({ profilePictureUrl: null })) };
  const service: any = new ChatwootService(
    { waInstances: { [instance.instanceName]: waInstance } } as any,
    new ConfigService(),
    { message: { findFirst: vi.fn(async () => null) } } as any,
    memoryCache() as any,
  );
  vi.spyOn(service, 'clientCw').mockImplementation(async () => {
    service.provider = provider;
    return client;
  });
  vi.spyOn(service, 'addLabelToContact').mockResolvedValue(true);
  vi.spyOn(service, 'getInbox').mockResolvedValue({ id: 7, name: 'evolution' });
  return { service, client, waInstance };
}

beforeEach(() => {
  chatwootRequest.mockReset();
  chatwootRequest.mockResolvedValue({ payload: [] });
});

describe('ChatwootService.findContactByIdentifier', () => {
  it('returns the contact whose identifier matches exactly, not the first partial search hit', async () => {
    const { service, client } = buildService();
    client.contacts.search.mockResolvedValue({
      payload: [
        { id: 1, identifier: phoneJid },
        { id: 2, identifier: lid },
      ],
    });

    expect(await service.findContactByIdentifier(instance, lid)).toEqual(expect.objectContaining({ id: 2 }));
  });

  it('falls back to the identifier filter when the search has no exact match', async () => {
    const { service } = buildService();
    chatwootRequest.mockResolvedValue({ payload: [{ id: 3, identifier: lid }] });

    expect(await service.findContactByIdentifier(instance, lid)).toEqual(expect.objectContaining({ id: 3 }));
  });
});

describe('ChatwootService.createContact', () => {
  it('does not store the digits of a LID as a phone number', async () => {
    const { service, client } = buildService();

    await service.createContact(instance, lid.split('@')[0], 7, false, 'Maria', null, lid);

    expect(client.contacts.create.mock.calls[0][0].data).not.toHaveProperty('phone_number');
    expect(client.contacts.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ identifier: lid }));
  });

  it('creates no contact without a phone for a channel whose id Chatwoot refuses', async () => {
    const { service, client } = buildService();
    client.contacts.create.mockRejectedValueOnce({ status: 422 });

    expect(await service.createContact(instance, '120363', 7, false, 'News', null, '120363@newsletter')).toBeNull();
    expect(client.contacts.create).toHaveBeenCalledTimes(1);
  });
});

describe('ChatwootService.createConversation', () => {
  it('opens a conversation for a LID message that carries no phone number', async () => {
    const { service, client } = buildService();
    vi.spyOn(service, 'findContact').mockResolvedValue(null);

    const conversationId = await service.createConversation(instance, {
      key: { id: 'LID-1', remoteJid: lid, fromMe: false, addressingMode: 'lid' },
      pushName: 'Maria',
    });

    expect(conversationId).toBe(99);
    expect(client.contacts.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ identifier: lid }));
  });
});

describe('ChatwootService.createConversation in a group', () => {
  it('creates the LID participant of a group message that comes without participantAlt', async () => {
    const { service, waInstance } = buildService();
    const group = ['120363', '000000002@g.us'].join('');
    (waInstance as any).client = { groupMetadata: vi.fn(async () => ({ subject: 'Grupo' })) };
    vi.spyOn(service, 'findContact').mockResolvedValue(null);
    const createContact = vi.spyOn(service, 'createContact');

    const conversationId = await service.createConversation(instance, {
      key: { id: 'G-LID-1', remoteJid: group, fromMe: false, addressingMode: 'lid', participant: lid },
      pushName: 'Maria',
    });

    expect(conversationId).toBe(99);
    expect(createContact).toHaveBeenCalledWith(instance, lid.split('@')[0], 7, false, 'Maria', null, lid);
  });
});

describe('ChatwootService.createConversation for an outgoing group message', () => {
  it('leaves the account owner contact alone', async () => {
    const { service, waInstance } = buildService();
    const group = ['120363', '000000003@g.us'].join('');
    const owner = ['5511', '900000005'].join('');
    (waInstance as any).client = { groupMetadata: vi.fn(async () => ({ subject: 'Grupo' })) };
    vi.spyOn(service, 'findContact').mockImplementation(async (_instance: any, id: string) =>
      id === owner ? { id: 11, name: '', identifier: `${owner}@s.whatsapp.net` } : null,
    );
    const updateContact = vi.spyOn(service, 'updateContact');
    const createContact = vi.spyOn(service, 'createContact');

    await service.createConversation(instance, {
      key: { id: 'G-OUT-1', remoteJid: group, fromMe: true, participant: `${owner}@s.whatsapp.net` },
      pushName: 'Você',
    });

    expect(updateContact).not.toHaveBeenCalledWith(instance, 11, expect.anything());
    expect(createContact.mock.calls.every(([, phone]) => phone !== owner)).toBe(true);
  });
});

describe('ChatwootService.resolveLidToPhone', () => {
  it('does not take the LID digits stored as phone_number for a WhatsApp number', async () => {
    const { service, client } = buildService();
    client.contacts.search.mockResolvedValue({
      payload: [{ id: 4, identifier: lid, phone_number: `+${lid.split('@')[0]}` }],
    });

    expect(await service.resolveLidToPhone(instance, { remoteJid: lid })).toBeNull();
  });

  it('resolves a LID to the phone number of the contact found by identifier', async () => {
    const { service, client } = buildService();
    client.contacts.search.mockResolvedValue({
      payload: [{ id: 4, identifier: lid, phone_number: `+${phoneJid.split('@')[0]}` }],
    });

    expect(await service.resolveLidToPhone(instance, { remoteJid: lid })).toBe(phoneJid);
  });
});

describe('ChatwootService.eventWhatsapp for a chat that comes with its LID', () => {
  const other = { instanceName: 'cw-other', instanceId: 'other-id' };
  const own = ['5511', '900000009@s.whatsapp.net'].join('');
  const wrong = ['5511', '900000666@s.whatsapp.net'].join('');

  function build() {
    const built = buildService();
    const { service, waInstance } = built;
    const monitor = service.waMonitor.waInstances;
    monitor[instance.instanceName] = { ...waInstance, wuid: own };
    monitor[other.instanceName] = { ...waInstance, wuid: own };
    const opened = vi.fn(async (_instance: any, _body: any) => null);
    vi.spyOn(service, 'createConversation').mockImplementation(opened as any);
    const send = async (key: object, from = instance) => {
      const body = { key: { id: 'M', remoteJid: lid, addressingMode: 'lid', ...key }, message: { conversation: 'oi' } };
      await service.eventWhatsapp('messages.upsert', from, body);
      return { caller: body.key.remoteJid, chatwoot: opened.mock.calls.at(-1)![1].key.remoteJid };
    };
    return { ...built, send };
  }
  /** What the Chatwoot of an instance answers about the LID. */
  const chatwootSays = (client: any, jid: string) =>
    client.contacts.search.mockResolvedValue({
      payload: [{ id: 1, identifier: lid, phone_number: `+${jid.split('@')[0]}` }],
    });

  it('never takes the number from the Chatwoot of another instance', async () => {
    const { client, send } = build();
    chatwootSays(client, wrong);
    await send({ fromMe: true }, other);

    client.contacts.search.mockResolvedValue({ payload: [] });
    expect(await send({ fromMe: false })).toEqual({ caller: lid, chatwoot: lid });
    expect(await send({ fromMe: false, remoteJidAlt: phoneJid })).toEqual({ caller: phoneJid, chatwoot: phoneJid });
  });

  it('does not learn for one instance what WhatsApp told another', async () => {
    const { send } = build();
    await send({ fromMe: false, remoteJidAlt: wrong }, other);
    expect(await send({ fromMe: false })).toEqual({ caller: lid, chatwoot: lid });
  });

  it('uses the number of a Chatwoot contact for its conversation only, not for the message of the caller', async () => {
    const { client, send } = build();
    chatwootSays(client, phoneJid);
    expect(await send({ fromMe: false })).toEqual({ caller: lid, chatwoot: phoneJid });
  });

  it('goes on in the same conversation once that contact is not found by its LID any more', async () => {
    const { client, send } = build();
    chatwootSays(client, phoneJid);
    await send({ fromMe: false });

    client.contacts.search.mockResolvedValue({ payload: [] });
    expect(await send({ fromMe: false })).toEqual({ caller: lid, chatwoot: phoneJid });
    expect(await send({ fromMe: false }, other)).toEqual({ caller: lid, chatwoot: lid });
    expect(await send({ fromMe: false, remoteJidAlt: wrong })).toEqual({ caller: wrong, chatwoot: wrong });
  });

  it('prefers the number that comes with the message to the one it remembers', async () => {
    const { send } = build();
    await send({ fromMe: false, remoteJidAlt: wrong });
    expect(await send({ fromMe: false, remoteJidAlt: phoneJid })).toEqual({ caller: phoneJid, chatwoot: phoneJid });
    // And remembers it for the messages that come without a number, also the own ones.
    expect(await send({ fromMe: false })).toEqual({ caller: phoneJid, chatwoot: phoneJid });
    expect(await send({ fromMe: true })).toEqual({ caller: phoneJid, chatwoot: phoneJid });
  });

  it.each([
    ['their number', phoneJid],
    ['every contact', '@s.whatsapp.net'],
  ])('leaves alone who is excluded by %s, also when they write from a LID', async (_how, excluded) => {
    const { service, client, waInstance, send } = build();
    vi.mocked(service.clientCw).mockImplementation(async () => {
      service.provider = { ...provider, ignoreJids: [excluded] };
      return client;
    });
    const getPNForLID = vi.fn(async (): Promise<string | null> => null);
    Object.assign(service.waMonitor.waInstances[instance.instanceName], {
      ...waInstance,
      client: { signalRepository: { lidMapping: { getPNForLID } } },
    });
    const key = { id: 'M', remoteJid: lid, remoteJidAlt: phoneJid, fromMe: false };
    await service.eventWhatsapp('messages.upsert', instance, { key, message: { conversation: 'oi' } });
    // The caller goes on with its message as it came.
    expect(key.remoteJid).toBe(lid);

    getPNForLID.mockResolvedValue(phoneJid.replace('@', ':4@'));
    const later = { id: 'N', remoteJid: '55@lid', fromMe: false };
    await service.eventWhatsapp('messages.upsert', instance, { key: later, message: { conversation: 'oi' } });
    expect(service.createConversation).not.toHaveBeenCalled();

    if (excluded === phoneJid) await expect(send({ fromMe: false, remoteJidAlt: wrong })).resolves.toBeTruthy();
  });

  it.each([
    ['with it', lid],
    ['alone', undefined],
  ])('leaves alone who is excluded by their LID, also when their number comes %s', async (_how, remoteJidAlt) => {
    const { service, client, waInstance } = build();
    Object.assign(service.waMonitor.waInstances[instance.instanceName], {
      ...waInstance,
      client: { signalRepository: { lidMapping: { getPNForLID: async () => phoneJid.replace('@', ':4@') } } },
    });
    vi.mocked(service.clientCw).mockImplementation(async () => {
      service.provider = { ...provider, ignoreJids: [lid] };
      return client;
    });
    const key = { id: 'M', remoteJid: phoneJid, remoteJidAlt, fromMe: false };
    await service.eventWhatsapp('messages.upsert', instance, { key, message: { conversation: 'oi' } });
    expect(service.createConversation).not.toHaveBeenCalled();
  });

  it('does not take the number of the account for the one of the contact', async () => {
    const { send } = build();
    const device = own.replace('@', ':12@');
    expect(await send({ fromMe: true, remoteJidAlt: device })).toEqual({ caller: lid, chatwoot: lid });
    expect(await send({ fromMe: false })).toEqual({ caller: lid, chatwoot: lid });
    expect(await send({ fromMe: true, remoteJidAlt: phoneJid })).toEqual({ caller: phoneJid, chatwoot: phoneJid });
  });
});

describe('ChatwootService when the number of a LID contact comes at last', () => {
  /** A Chatwoot that finds its contacts by phone number, or by identifier. */
  function build(contact: any) {
    const built = buildService();
    const { service, client, waInstance } = built;
    service.waMonitor.waInstances[instance.instanceName] = { ...waInstance, wuid: 'own@s.whatsapp.net' };
    const contacts = [contact];
    client.contacts.search.mockImplementation((async ({ q }: any) => ({
      payload: contacts.filter(({ identifier }) => identifier === q),
    })) as any);
    client.contacts.update.mockImplementation(async ({ id, data }: any) =>
      Object.assign(
        contacts.find((one) => one.id === id),
        data,
      ),
    );
    // As Chatwoot does: an identifier is of one contact only.
    client.contacts.create.mockImplementation((async ({ data }: any) => {
      if (contacts.some(({ identifier }) => identifier === data.identifier)) throw { status: 422 };
      contacts.push({ id: 5, ...data });
      return { id: 5 };
    }) as any);
    client.conversations.filter.mockResolvedValue({ payload: [{ id: 50, inbox_id: 7, status: 'open' }] } as any);
    chatwootRequest.mockImplementation(async (_config: any, { url, body }: any) => {
      if (!url.endsWith('/contacts/filter')) return { payload: [] };
      const wanted = body.payload.map(({ attribute_key, values }: any) => [attribute_key, values[0]]);
      return {
        payload: contacts.filter((one) =>
          wanted.some(([field, value]: string[]) => (one[field] ?? '').replace('+', '') === value),
        ),
      };
    });
    const created: number[] = [];
    const createConversation = service.createConversation.bind(service);
    vi.spyOn(service, 'createConversation').mockImplementation(async (...args: any[]) => {
      created.push(await createConversation(...args));
      return null;
    });
    const receive = (key: object) =>
      service.eventWhatsapp('messages.upsert', instance, {
        key: { id: 'M', remoteJid: lid, fromMe: false, addressingMode: 'lid', ...key },
        pushName: 'Maria',
        message: { conversation: 'oi' },
      });
    return { ...built, receive, contacts, created };
  }

  it.each([
    ['a LID with its number', { remoteJidAlt: phoneJid }],
    ['the number with its LID', { remoteJid: phoneJid, remoteJidAlt: lid }],
  ])('goes on with the same contact in a message from %s', async (_how, key) => {
    const { client, receive, contacts, created } = build({ id: 4, name: 'Maria', identifier: lid, phone_number: null });
    await receive(key);
    expect(client.contacts.create).not.toHaveBeenCalled();
    expect(contacts).toMatchObject([{ id: 4, identifier: phoneJid, phone_number: `+${phoneJid.split('@')[0]}` }]);
    expect(created).toEqual([50]);
  });

  it('keeps the phone number that an agent wrote on it', async () => {
    const { receive, contacts, created } = build({ id: 4, name: 'Maria', identifier: lid, phone_number: '+999' });
    await receive({ remoteJidAlt: phoneJid });
    expect(contacts).toHaveLength(1);
    expect(created).toEqual([50]);
    expect(contacts[0]).toMatchObject({ identifier: phoneJid, phone_number: '+999' });
  });
});

describe('ChatwootService when an agent wrote the phone of somebody in the contact of another person', () => {
  const ana = phoneJid;
  const berta = ['5511', '900000077@s.whatsapp.net'].join('');
  const bertaLid = '777@lid';
  const plus = (jid: string) => `+${jid.split('@')[0]}`;

  /** A Chatwoot where a phone number and an identifier are of one contact only. */
  function build(contacts: any[]) {
    const built = buildService();
    const { service, client, waInstance } = built;
    service.waMonitor.waInstances[instance.instanceName] = { ...waInstance, wuid: 'own@s.whatsapp.net' };
    const taken = (data: any, id?: number) =>
      contacts.some(
        (one) =>
          one.id !== id &&
          ((data.identifier && one.identifier === data.identifier) ||
            (data.phone_number && one.phone_number === data.phone_number)),
      );
    client.contacts.search.mockImplementation((async ({ q }: any) => ({
      payload: contacts.filter(({ identifier }) => identifier === q),
    })) as any);
    client.contacts.create.mockImplementation((async ({ data }: any) => {
      if (taken(data)) throw { status: 422 };
      const contact = { id: contacts.length + 1, ...data };
      contacts.push(contact);
      return { payload: { contact } };
    }) as any);
    client.contacts.update.mockImplementation(async ({ id, data }: any) => {
      if (taken(data, id)) throw { status: 422 };
      return Object.assign(
        contacts.find((one) => one.id === id),
        data,
      );
    });
    client.conversations.create.mockImplementation((async ({ data }: any) => ({ id: 100 + +data.contact_id })) as any);
    client.conversations.get.mockImplementation(async ({ conversationId }: any) => ({ id: conversationId }));
    chatwootRequest.mockImplementation(async (_config: any, { url, body }: any) => {
      if (!url.endsWith('/contacts/filter')) return { payload: [] };
      const wanted = body.payload.map(({ attribute_key, values }: any) => [attribute_key, values[0]]);
      return {
        payload: contacts.filter((one) =>
          wanted.some(([field, value]: string[]) => (one[field] ?? '').replace('+', '') === value),
        ),
      };
    });
    const opened: number[] = [];
    const createConversation = service.createConversation.bind(service);
    vi.spyOn(service, 'createConversation').mockImplementation(async (...args: any[]) => {
      opened.push(await createConversation(...args));
      return null;
    });
    const receive = (key: object) =>
      service.eventWhatsapp('messages.upsert', instance, {
        key: { id: 'M', fromMe: false, ...key },
        pushName: 'name',
        message: { conversation: 'oi' },
      });
    return { ...built, contacts, opened, receive };
  }

  it.each([
    ['their number', berta],
    ['their LID', bertaLid],
  ])(
    'opens a conversation for who has the phone, and leaves the other contact, known by %s',
    async (_how, identifier) => {
      const { contacts, opened, receive } = build([{ id: 1, name: 'Berta', identifier, phone_number: plus(ana) }]);
      await receive({ remoteJid: ana, remoteJidAlt: lid });
      expect(contacts).toMatchObject([{ identifier, phone_number: plus(ana) }, { identifier: ana }]);
      expect(opened).toEqual([102]);
    },
  );

  it.each([
    ['opens a conversation for the number when WhatsApp has another LID for it', lid, [102]],
    ['goes on in the contact when WhatsApp has its LID for the number', bertaLid, [101]],
    ['goes on in the contact when WhatsApp has no LID for the number', null, [101]],
  ])('in an own message without a LID, %s', async (_how, known, conversation) => {
    const { service, contacts, opened, receive } = build([
      { id: 1, name: 'Berta', identifier: bertaLid, phone_number: plus(ana) },
    ]);
    const getLIDForPN = vi.fn(async (jid: string) => (jid === ana ? known : null));
    const lidMapping = { getPNForLID: async (): Promise<string | null> => null, getLIDForPN };
    service.waMonitor.waInstances[instance.instanceName].client = { signalRepository: { lidMapping } };

    await receive({ remoteJid: ana, fromMe: true });
    expect(opened).toEqual(conversation);
    expect(contacts.map(({ identifier }) => identifier)).toEqual(known === lid ? [bertaLid, ana] : [ana]);
    // Without this option Baileys asks WhatsApp, over the network, for each number that it does not know.
    expect(getLIDForPN).toHaveBeenCalled();
    for (const call of getLIDForPN.mock.calls) expect(call).toEqual([ana, { useUSync: false }]);
  });

  it('goes on with who was known by their LID, without their phone, that is in the other contact', async () => {
    const { contacts, opened, receive } = build([
      { id: 1, name: 'Berta', identifier: berta, phone_number: plus(ana) },
      { id: 2, name: 'Ana', identifier: lid },
    ]);
    await receive({ remoteJid: ana, remoteJidAlt: lid });
    expect(contacts).toHaveLength(2);
    expect(contacts[1]).toMatchObject({ identifier: ana });
    expect(opened).toEqual([102]);
  });

  it('does not send a LID to the conversation of who has the phone of its contact', async () => {
    const { contacts, opened, receive } = build([
      { id: 1, name: 'Berta', identifier: bertaLid, phone_number: plus(ana) },
      { id: 2, name: 'Ana', identifier: ana },
    ]);
    await receive({ remoteJid: bertaLid });
    expect(opened).toEqual([101]);
    expect(contacts).toMatchObject([{ identifier: bertaLid }, { identifier: ana }]);
  });

  it('does not mix a LID with who has the phone of its contact written in the other way', async () => {
    const withoutNine = plus(ana).slice(0, 5) + plus(ana).slice(6);
    const { service, client, contacts, opened, receive } = build([
      { id: 1, name: 'Berta', identifier: bertaLid, phone_number: plus(ana) },
      { id: 2, name: 'Ana', identifier: `${withoutNine.slice(1)}@s.whatsapp.net`, phone_number: withoutNine },
    ]);
    vi.mocked(service.clientCw).mockImplementation(async () => {
      service.provider = { ...provider, mergeBrazilContacts: true };
      return client;
    });
    await receive({ remoteJid: bertaLid });
    expect(opened).toEqual([101]);
    expect(contacts).toMatchObject([{ identifier: bertaLid }, { phone_number: withoutNine }]);
    const urls = chatwootRequest.mock.calls.map(([, { url }]) => url);
    expect(urls.filter((url) => url.endsWith('/contact_merge'))).toEqual([]);
  });

  it('forgets the phone that an agent takes out of the contact of a LID', async () => {
    const { service, contacts, opened, receive } = build([
      { id: 1, name: 'Berta', identifier: bertaLid, phone_number: plus(ana) },
    ]);
    await receive({ remoteJid: bertaLid });
    contacts[0].phone_number = null;
    contacts.push({ id: 2, name: 'Ana', identifier: ana, phone_number: plus(ana) });
    expect(await service.resolveLidToPhone(instance, { remoteJid: bertaLid })).toBeNull();
    await receive({ remoteJid: bertaLid });
    expect(opened).toEqual([101, 101]);
  });

  it('does not give the contact of a LID the number that only its phone says', async () => {
    const { contacts, opened, receive } = build([
      { id: 1, name: 'Berta', identifier: bertaLid, phone_number: plus(ana) },
    ]);
    await receive({ remoteJid: bertaLid });
    expect(contacts).toMatchObject([{ identifier: bertaLid }]);
    await receive({ remoteJid: ana, remoteJidAlt: lid });
    expect(contacts).toMatchObject([{ identifier: bertaLid }, { identifier: ana }]);
    expect(opened).toEqual([101, 102]);
  });
});

describe('ChatwootService with somebody excluded who writes in a group', () => {
  const group = ['120363', '000000004@g.us'].join('');

  it.each([
    ['their number', [phoneJid], { participant: phoneJid }, false],
    ['their number, from a LID', [phoneJid], { participant: lid, participantAlt: phoneJid }, false],
    ['their LID', [lid], { participant: phoneJid, participantAlt: lid }, false],
    ['every contact', ['@s.whatsapp.net'], { participant: phoneJid }, true],
    ['nothing', [], { participant: phoneJid }, true],
  ])('by %s: the message comes in, and their contact only as before', async (_how, ignoreJids, who, isCreated) => {
    const { service, client, waInstance } = buildService();
    (waInstance as any).client = { groupMetadata: vi.fn(async () => ({ subject: 'Grupo' })) };
    vi.mocked(service.clientCw).mockImplementation(async () => {
      service.provider = { ...provider, ignoreJids };
      return client;
    });
    const key = { id: 'G', remoteJid: group, fromMe: false, addressingMode: 'lid', ...who };
    expect(await service.createConversation(instance, { key, pushName: 'Maria' })).toBe(99);

    const created = client.contacts.create.mock.calls.map(([{ data }]: any) => data.name);
    expect(created).toEqual(isCreated ? ['Maria', 'Grupo (GROUP)'] : ['Grupo (GROUP)']);
  });
});

it('leaves out the notices of WhatsApp when every contact is excluded', () => {
  expect(isIgnoredJid(['@s.whatsapp.net'], '0@s.whatsapp.net')).toBe(true);
  expect(isIgnoredJid(['@g.us'], '0@s.whatsapp.net')).toBe(false);
});

describe('ChatwootService.createConversation for an own message to a LID', () => {
  it('opens the conversation of the contact, not one with the number of the account', async () => {
    const { service, client, waInstance } = buildService();
    const own = ['5511', '900000009@s.whatsapp.net'].join('');
    (waInstance as any).wuid = own;
    vi.spyOn(service, 'findContact').mockResolvedValue(null);

    await service.createConversation(instance, {
      key: { id: 'OWN-1', remoteJid: lid, remoteJidAlt: own, fromMe: true, addressingMode: 'lid' },
    });

    expect(client.contacts.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ identifier: lid }));
  });
});

describe('ChatwootService.getOpenConversationByContact', () => {
  it('finds the open conversation of this inbox through the contact and inbox filter', async () => {
    const { service, client } = buildService();
    client.conversations.filter.mockResolvedValue({ payload: [{ id: 5, inbox_id: 7, status: 'open' }] });

    const conversation = await service.getOpenConversationByContact(instance, { id: 7 }, { id: 9 });

    expect(conversation).toEqual(expect.objectContaining({ id: 5 }));
  });

  it('falls back to the contact conversations when Chatwoot rejects the contact_id filter', async () => {
    const { service, client } = buildService();
    client.conversations.filter.mockRejectedValue(Object.assign(new Error('bad filter'), { status: 422 }));
    client.contacts.listConversations.mockResolvedValue({ payload: [{ id: 6, inbox_id: 7, status: 'open' }] });

    const conversation = await service.getOpenConversationByContact(instance, { id: 7 }, { id: 9 });

    expect(conversation).toEqual(expect.objectContaining({ id: 6 }));
  });
});

describe('ChatwootService.eventWhatsapp', () => {
  it('skips a message whose key.id is already in the Chatwoot conversation', async () => {
    const { service } = buildService();
    vi.spyOn(service, 'createConversation').mockResolvedValue(42);
    vi.spyOn(service, 'isImportHistoryAvailable').mockReturnValue(true);
    vi.spyOn(chatwootImport, 'getExistingSourceIds').mockResolvedValue(new Set(['WAID:DUP-1']));
    const createMessage = vi.spyOn(service, 'createMessage').mockResolvedValue({ id: 1 });

    await service.eventWhatsapp('messages.upsert', instance, {
      key: { id: 'DUP-1', remoteJid: phoneJid, fromMe: false },
      pushName: 'Maria',
      message: { conversation: 'oi de novo' },
      messageType: 'conversation',
    });

    expect(createMessage).not.toHaveBeenCalled();
  });
});

describe('ChatwootService.markMessageAsFailed', () => {
  function serviceWithDatabase(query = vi.fn(async () => ({ rowCount: 1 }))) {
    const { service } = buildService();
    service.pgClient = { query };
    service.prismaRepository.chatwoot = { findUnique: vi.fn(async () => provider) };
    vi.spyOn(chatwootImport, 'getChatwootUser').mockResolvedValue({ user_type: 'User', user_id: 1 });
    return { service, query };
  }

  it('sets the Chatwoot message to failed and keeps the WhatsApp error in its attributes', async () => {
    const { service, query } = serviceWithDatabase();

    await service.markMessageAsFailed({ chatwootMessageId: 55 }, { status: 'ERROR', code: '479', keyId: 'OUT-1' });

    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/SET\s+status = 3/);
    expect(params[1]).toBe(55);
    expect(JSON.parse(params[0]).evolution_error).toEqual(
      expect.objectContaining({ status: 'ERROR', code: '479', key_id: 'OUT-1' }),
    );
  });

  it('does nothing for a message that never reached Chatwoot', async () => {
    const { service, query } = serviceWithDatabase();

    await service.markMessageAsFailed({ chatwootMessageId: null }, { status: 'ERROR' });

    expect(query).not.toHaveBeenCalled();
  });

  // It runs inside the messages.update loop: a throw would drop the rest of the batch.
  it('does not throw when the Chatwoot database refuses the update', async () => {
    const { service } = serviceWithDatabase(vi.fn(async () => Promise.reject(new Error('connection refused'))));

    await expect(service.markMessageAsFailed({ chatwootMessageId: 55 }, { status: 'ERROR' })).resolves.toBeUndefined();
  });

  it('does nothing without a connection to the Chatwoot database', async () => {
    const { service } = buildService();
    service.pgClient = undefined;

    await expect(service.markMessageAsFailed({ chatwootMessageId: 55 }, { status: 'ERROR' })).resolves.toBeUndefined();
  });
});

describe('ChatwootService.eventWhatsapp for a text that quotes another message', () => {
  afterEach(() => vi.restoreAllMocks());

  it('looks the quoted message up only among the messages of the same instance', async () => {
    const { service } = buildService();
    vi.spyOn(service, 'createConversation').mockResolvedValue(null);

    await service.eventWhatsapp('messages.upsert', instance, {
      key: { id: 'REPLY1', remoteJid: phoneJid, fromMe: false },
      messageType: 'conversation',
      message: { conversation: 'sí' },
      contextInfo: { stanzaId: 'ORIGINAL1' },
    });

    expect(service.prismaRepository.message.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        instanceId: instance.instanceId,
        key: expect.objectContaining({ equals: 'ORIGINAL1' }),
      }),
    });
  });

  it('looks it up through the index on MySQL', async () => {
    const { service } = buildService();
    vi.spyOn(service, 'createConversation').mockResolvedValue(null);
    const get = configService.get.bind(configService);
    vi.spyOn(configService, 'get').mockImplementation(((name: any) =>
      name === 'DATABASE' ? { ...get(name), PROVIDER: 'mysql' } : get(name)) as any);
    service.prismaRepository.$queryRaw = vi.fn(async () => [{ id: 'row-1' }]);

    await service.eventWhatsapp('messages.upsert', instance, {
      key: { id: 'REPLY1', remoteJid: phoneJid, fromMe: false },
      messageType: 'conversation',
      message: { conversation: 'sí' },
      contextInfo: { stanzaId: 'ORIGINAL1' },
    });

    expect(service.prismaRepository.message.findFirst).toHaveBeenCalledWith({
      where: { instanceId: instance.instanceId, id: { in: ['row-1'] }, chatwootMessageId: { not: null } },
    });
  });
});

describe('ChatwootService.eventWhatsapp for a message from a WhatsApp ad', () => {
  const externalAdReply = {
    title: 'Promo de verão',
    body: 'Desconto na primeira compra',
    thumbnailUrl: 'https://cdn.example.com/ad.jpg',
    sourceUrl: 'https://fb.me/ad',
    sourceId: '120200000000000',
    sourceType: 'ad',
  };
  const adMessage = {
    key: { id: 'AD-1', remoteJid: phoneJid, fromMe: false },
    pushName: 'Maria',
    message: { extendedTextMessage: { text: 'Quero saber mais', contextInfo: { externalAdReply } } },
    contextInfo: { externalAdReply },
    messageType: 'extendedTextMessage',
  };
  const referral = {
    source_id: externalAdReply.sourceId,
    source_type: 'ad',
    source_url: externalAdReply.sourceUrl,
    headline: externalAdReply.title,
    body: externalAdReply.body,
    image_url: externalAdReply.thumbnailUrl,
  };

  afterEach(() => vi.restoreAllMocks());

  function adService() {
    const { service, waInstance } = buildService();
    vi.spyOn(service, 'createConversation').mockResolvedValue(42);
    vi.spyOn(service, 'isImportHistoryAvailable').mockReturnValue(false);
    const createMessage = vi.spyOn(service, 'createMessage').mockResolvedValue({ id: 1 });
    const sendData = vi.spyOn(service, 'sendData').mockResolvedValue({ id: 2 });
    return { service, createMessage, sendData, waInstance };
  }

  it('asks for the thumbnail through the proxy of the instance, and never for an internal address', async () => {
    const outbound = { ALLOW_PRIVATE_NETWORK: true };
    const get = configService.get.bind(configService);
    vi.spyOn(configService, 'get').mockImplementation(((key: any) => (key === 'OUTBOUND' ? outbound : get(key))) as any);
    const picture = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#fff' } }).png().toBuffer();
    const site = createServer((req, res) => {
      if (req.url === '/moved') res.writeHead(302, { location: '/ad.png' }).end();
      else if (req.url === '/inside') res.writeHead(302, { location: 'http://127.0.0.1:1/ad.png' }).end();
      else res.writeHead(200, { 'content-type': 'image/png' }).end(picture);
    });
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    const proxy = await recordingProxy('http', { '192.0.2.10': (site.address() as AddressInfo).port });
    const agent = makeProxyAgent(proxy.settings);
    outbound.ALLOW_PRIVATE_NETWORK = false;
    const net = withoutInternet();
    try {
      const ask = async (path: string) => {
        const { service, createMessage, sendData, waInstance } = adService();
        Object.assign(waInstance, { mediaAgent: async () => agent });
        const ad = { ...externalAdReply, thumbnailUrl: `http://192.0.2.10${path}` };
        proxy.asked.length = 0;
        await service.eventWhatsapp('messages.upsert', instance, received('Quero saber mais', ad));
        return { withPicture: sendData.mock.calls.length, without: createMessage.mock.calls.length, asked: [...proxy.asked] };
      };
      const site80 = '192.0.2.10:80';
      expect(await ask('/ad.png')).toEqual({ withPicture: 1, without: 0, asked: [site80] });
      expect(await ask('/moved')).toEqual({ withPicture: 1, without: 0, asked: [site80, site80] });
      expect(await ask('/inside')).toEqual({ withPicture: 0, without: 1, asked: [site80] });
      expect(net.direct).toEqual([]);
    } finally {
      net.restore();
      proxy.close();
      site.close();
    }
  });

  it('still delivers the message, with the ad referral, when the thumbnail cannot be downloaded', async () => {
    const { service, createMessage } = adService();
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('403 Forbidden'));

    await service.eventWhatsapp('messages.upsert', instance, adMessage);

    expect(createMessage).toHaveBeenCalledTimes(1);
    const args = createMessage.mock.calls[0];
    expect(args[2]).toContain('Quero saber mais');
    expect(args[2]).toContain(externalAdReply.sourceUrl);
    expect(args[9]).toEqual(referral);
  });

  /** What the channel gives for a text that WhatsApp sends with that `externalAdReply`. */
  const received = (text: string, adReply: object, key: object = {}) => {
    const channel: any = Object.create(BaileysStartupService.prototype);
    Object.assign(channel, { instance: {}, instanceId: instance.instanceId });
    return channel.prepareMessage({
      key: { ...adMessage.key, ...key },
      pushName: 'Maria',
      messageTimestamp: 1_700_000_000,
      message: proto.Message.fromObject({
        extendedTextMessage: { text, contextInfo: { externalAdReply: adReply } },
      }),
    });
  };
  // As the API makes them for a text of its own: see generateLinkPreview.
  const linkPreview = {
    title: 'Shop',
    body: 'The page',
    mediaType: 2,
    thumbnailUrl: 'https://shop.example/a.jpg',
    sourceUrl: 'https://shop.example',
    mediaUrl: 'https://shop.example',
    renderLargerThumbnail: true,
  };

  it('delivers a text that answers an ad with its referral', async () => {
    const { service, sendData } = adService();
    const data = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#fff' } })
      .jpeg()
      .toBuffer();
    vi.spyOn(axios, 'get').mockResolvedValue({ data, headers: { 'content-type': 'image/jpeg' } });

    await service.eventWhatsapp('messages.upsert', instance, received('Quero saber mais', externalAdReply));

    expect(sendData).toHaveBeenCalledTimes(1);
    expect(sendData.mock.calls[0][4]).toContain('Quero saber mais');
    expect(sendData.mock.calls[0][4]).toContain(externalAdReply.title);
    expect(sendData.mock.calls[0][9]).toEqual(referral);
  });

  it.each([
    ['a link preview of a contact', linkPreview, {}],
    ['our own link preview', linkPreview, { fromMe: true }],
    ['a card without an ad behind it', { title: 'Shop', body: 'Web', showAdAttribution: true }, {}],
    ['our own text with an ad', externalAdReply, { fromMe: true }],
  ])('leaves %s as the text it is', async (_case, adReply, key) => {
    const { service, createMessage, sendData } = adService();
    const download = vi.spyOn(axios, 'get');

    await service.eventWhatsapp('messages.upsert', instance, received('https://shop.example', adReply, key));

    expect(download).not.toHaveBeenCalled();
    expect(sendData).not.toHaveBeenCalled();
    expect(createMessage.mock.calls[0][2]).toBe('https://shop.example');
  });

  it('leaves a contact card that answers an ad as the card it is', async () => {
    const { service, createMessage, sendData } = adService();
    const download = vi.spyOn(axios, 'get');
    const channel: any = Object.create(BaileysStartupService.prototype);
    Object.assign(channel, { instance: {}, instanceId: instance.instanceId });
    const vcard = 'BEGIN:VCARD\nVERSION:3.0\nFN:Ana\nEND:VCARD';
    const card = channel.prepareMessage({
      key: adMessage.key,
      pushName: 'Maria',
      messageTimestamp: 1_700_000_000,
      message: proto.Message.fromObject({
        contactMessage: { displayName: 'Ana', vcard, contextInfo: { externalAdReply } },
      }),
    });

    await service.eventWhatsapp('messages.upsert', instance, card);

    expect(card.contextInfo.externalAdReply.title).toBe(externalAdReply.title);
    expect(download).not.toHaveBeenCalled();
    expect(sendData).not.toHaveBeenCalled();
    expect(createMessage.mock.calls[0][2]).toContain('Ana');
  });

  it('names who writes in a group, also when the text brings an ad', async () => {
    const { service, createMessage } = adService();
    const inGroup = { remoteJid: '120363000000000001@g.us', participant: phoneJid };

    await service.eventWhatsapp('messages.upsert', instance, received('Olha', externalAdReply, inGroup));

    expect(createMessage.mock.calls[0][2]).toMatch(/Maria:\*\*\n\nOlha$/);
  });

  it('sends the thumbnail as it came, with the ad referral, when it cannot be resized', async () => {
    const { service, sendData } = adService();
    vi.spyOn(axios, 'get').mockResolvedValue({
      data: Buffer.from('not an image'),
      headers: { 'content-type': 'image/jpeg' },
    });

    await service.eventWhatsapp('messages.upsert', instance, adMessage);

    expect(sendData).toHaveBeenCalledTimes(1);
    const args = sendData.mock.calls[0];
    expect(args[2]).toMatch(/\.jpe?g$/);
    expect(args[9]).toEqual(referral);
  });

  it('resizes a normal thumbnail, and leaves alone one with too many pixels', async () => {
    const { service, sendData } = adService();
    const picture = (width: number, height: number) =>
      sharp({ create: { width, height, channels: 3, background: '#fff' } })
        .png()
        .toBuffer();
    const sent = async (data: Buffer) => {
      vi.spyOn(axios, 'get').mockResolvedValue({ data, headers: { 'content-type': 'image/png' } });
      await service.eventWhatsapp('messages.upsert', instance, adMessage);
      return sendData.mock.calls.at(-1)![1].read();
    };

    expect(await sharp(await sent(await picture(640, 480))).metadata()).toMatchObject({ width: 320, height: 180 });

    const huge = await picture(5000, 5000);
    expect((await sent(huge)).equals(huge)).toBe(true);
  });

  it('reads only the first page of a thumbnail', async () => {
    const { service, sendData } = adService();
    const page = (background: string) =>
      sharp({ create: { width: 640, height: 360, channels: 3, background } })
        .png()
        .toBuffer();
    const data = await sharp([await page('#f00'), await page('#00f')], { join: { animated: true } })
      .gif()
      .toBuffer();
    expect((await sharp(data).metadata()).pages).toBe(2);
    vi.spyOn(axios, 'get').mockResolvedValue({ data, headers: { 'content-type': 'image/gif' } });

    await service.eventWhatsapp('messages.upsert', instance, adMessage);

    const sent = sendData.mock.calls[0][1].read();
    expect(await sharp(sent).metadata()).toMatchObject({ format: 'png', width: 320, height: 180 });
  });

  it('sends a drawing as it came', async () => {
    const { service, sendData } = adService();
    const data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"></svg>');
    vi.spyOn(axios, 'get').mockResolvedValue({ data, headers: { 'content-type': 'image/svg+xml' } });

    await service.eventWhatsapp('messages.upsert', instance, adMessage);

    expect(sendData.mock.calls[0][1].read().equals(data)).toBe(true);
  });

  it.each([
    ['once without the thumbnail that Chatwoot refuses', { response: { status: 422 } }, 1],
    ['once without the thumbnail that is too big for Chatwoot', { response: { status: 413 } }, 1],
    ['nothing else when Chatwoot fails, as it may have it', { response: { status: 502 } }, 0],
    ['nothing else when the answer is lost, as it may have it', { code: 'ECONNABORTED' }, 0],
  ])('sends %s', async (_what, failure, times) => {
    const { service, createMessage, sendData } = adService();
    sendData.mockRestore();
    vi.spyOn(axios, 'get').mockResolvedValue({
      data: Buffer.from('<svg/>'),
      headers: { 'content-type': 'image/svg+xml' },
    });
    const upload = vi.spyOn(axios, 'request').mockRejectedValue(Object.assign(new Error('refused'), failure));

    await service.eventWhatsapp('messages.upsert', instance, adMessage);

    expect(upload).toHaveBeenCalledTimes(1);
    expect(createMessage).toHaveBeenCalledTimes(times);
    if (times) {
      expect(createMessage.mock.calls[0][2]).toContain('Quero saber mais');
      expect(createMessage.mock.calls[0][9]).toEqual(referral);
    }
  });

  it.each(['jpeg', 'png', 'gif', 'webp', 'tiff'] as const)('resizes a thumbnail in %s', async (format) => {
    const { service, sendData } = adService();
    const data = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#f00' } })
      .toFormat(format)
      .toBuffer();
    vi.spyOn(axios, 'get').mockResolvedValue({ data, headers: { 'content-type': `image/${format}` } });

    await service.eventWhatsapp('messages.upsert', instance, adMessage);

    const sent = sendData.mock.calls[0][1].read();
    expect(await sharp(sent).metadata()).toMatchObject({ format: 'png', width: 320, height: 180 });
  });

  it('turns a photo the way it says it was taken', async () => {
    const { service, sendData } = adService();
    const red = await sharp({ create: { width: 320, height: 360, channels: 3, background: '#f00' } })
      .png()
      .toBuffer();
    const data = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#fff' } })
      .composite([{ input: red, left: 0, top: 0 }])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    vi.spyOn(axios, 'get').mockResolvedValue({ data, headers: { 'content-type': 'image/jpeg' } });

    await service.eventWhatsapp('messages.upsert', instance, adMessage);

    // What was on the left is now on top.
    const pixels = await sharp(sendData.mock.calls[0][1].read()).removeAlpha().raw().toBuffer();
    expect(pixels[(10 * 320 + 310) * 3 + 1]).toBeLessThan(10);
    expect(pixels[(170 * 320 + 10) * 3 + 1]).toBeGreaterThan(245);
  });

  it('stops the download of a thumbnail that is too big, and delivers the message', async () => {
    const { service, createMessage, sendData } = adService();
    const server = createServer((_req, res) => {
      res.setHeader('content-type', 'image/png');
      Readable.from(Array(200).fill(Buffer.alloc(100_000))).pipe(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const get = axios.get.bind(axios);
    const download = vi
      .spyOn(axios, 'get')
      .mockImplementation((_url, config) => get(`http://127.0.0.1:${port}`, { ...config, httpAgent: undefined }));

    await service.eventWhatsapp('messages.upsert', instance, adMessage);
    server.closeAllConnections();
    server.close();

    expect(download.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(sendData).not.toHaveBeenCalled();
    expect(createMessage.mock.calls[0][2]).toContain('Quero saber mais');
  });
});

describe('ChatwootService bot contact', () => {
  const number = ['5511', '900000001'].join('');

  afterEach(() => vi.restoreAllMocks());

  function botService(state = 'close') {
    const { service, client, waInstance } = buildService();
    Object.assign(waInstance, { instanceId: 'instance-id', connectionStatus: { state }, connectToWhatsapp: vi.fn() });
    vi.spyOn(service, 'createBotMessage').mockResolvedValue({ id: 1 });
    return { service, client, waInstance };
  }

  const botMessage = (content: string) => ({
    event: 'message_created',
    message_type: 'outgoing',
    content,
    conversation: { meta: { sender: { identifier: '123456' } }, messages: [] },
    inbox: { name: 'evolution' },
  });

  it.each([
    ['/init', undefined],
    ['/iniciar', undefined],
    [`/init:${number}`, number],
    [`/iniciar:${number}`, number],
  ])('connects the instance on %s', async (content, pairingNumber) => {
    const { service, waInstance } = botService();
    Object.assign(waInstance, { integration: 'WHATSAPP-BAILEYS' });

    await service.receiveWebhook(instance, botMessage(content));

    expect(waInstance.connectToWhatsapp).toHaveBeenCalledWith(pairingNumber);
  });

  it.each(['WHATSAPP-BUSINESS', 'EVOHUB', 'EVOLUTION'])(
    'gives no phone to %s, which would take it for a message',
    async (integration) => {
      const { service, waInstance } = botService();
      Object.assign(waInstance, { integration });

      await service.receiveWebhook(instance, botMessage(`/init:${number}`));

      expect(waInstance.connectToWhatsapp).toHaveBeenCalledExactlyOnceWith(undefined);
    },
  );

  it('does not connect on a message that only contains "init" inside a word', async () => {
    const { service, waInstance } = botService();

    await service.receiveWebhook(instance, botMessage('Conexão definitiva amanhã'));

    expect(waInstance.connectToWhatsapp).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, undefined],
    ['https://cdn.example.test/logo.png', 'https://cdn.example.test/logo.png'],
  ])('creates the bot contact with the logo %j of the settings, and no other', async (logo, avatar) => {
    vi.stubEnv('CHATWOOT_BOT_CONTACT', 'true');
    const { service, client } = buildService();
    vi.unstubAllEnvs();
    vi.spyOn(service, 'findContact').mockResolvedValue(null);
    Object.assign(client, { inboxes: { list: async () => ({ payload: [] }), create: async () => ({ id: 7 }) } });

    await service.initInstanceChatwoot(instance, 'evolution', 'https://api.example.test/hook', false, '', '', logo);

    expect(client.contacts.create).toHaveBeenCalledTimes(1);
    expect(client.contacts.create.mock.calls[0][0].data.avatar_url).toBe(avatar);
  });

  it('reopens the latest resolved bot conversation of the inbox to post the QR code', async () => {
    const { service, client } = buildService();
    vi.spyOn(service, 'findContact').mockResolvedValue({ id: 9, identifier: '123456' });
    vi.spyOn(service, 'getOpenConversationByContact').mockResolvedValue(null);
    client.contacts.listConversations.mockResolvedValue({
      payload: [
        { id: 3, inbox_id: 7, status: 'resolved' },
        { id: 5, inbox_id: 7, status: 'resolved' },
        { id: 8, inbox_id: 2, status: 'open' },
      ],
    });
    Object.assign(client.conversations, { toggleStatus: vi.fn(async () => ({})) });
    Object.assign(client, { messages: { create: vi.fn(async () => ({ id: 77 })) } });

    await service.createBotMessage(instance, 'QR code', 'incoming');

    expect((client.conversations as any).toggleStatus).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 5, data: { status: 'open' } }),
    );
    expect((client as any).messages.create).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 5 }));
  });
});

describe('ChatwootService.receiveWebhook for the answer of an agent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('marks as read the last message of the chat that was answered, and of no other', async () => {
    const { service, waInstance } = buildService();
    const rows = [
      { conversation: 5, at: 9, id: 'OTHER', remoteJid: ['5511', '900000666@s.whatsapp.net'].join('') },
      { conversation: 7, at: 1, id: 'OLD', remoteJid: phoneJid },
      { conversation: 7, at: 2, id: 'LAST', remoteJid: phoneJid },
    ].map(({ conversation, at, id, remoteJid }) => ({
      chatwootConversationId: conversation,
      messageTimestamp: at,
      key: { id, remoteJid, fromMe: false },
    }));
    const updateMany = vi.fn();
    service.prismaRepository.message = {
      updateMany,
      findFirst: vi.fn(async ({ where, orderBy }: any) => {
        const wanted = where.chatwootConversationId;
        const found = rows.filter((row) => wanted === undefined || row.chatwootConversationId === wanted);
        return (orderBy ? found.sort((a, b) => b.messageTimestamp - a.messageTimestamp) : found)[0] ?? null;
      }),
    };
    const markMessageAsRead = vi.fn();
    Object.assign(waInstance, { markMessageAsRead, textMessage: vi.fn(async () => ({ key: { id: 'SENT' } })) });
    vi.spyOn(service, 'updateChatwootMessageId').mockResolvedValue(undefined);
    const get = service.configService.get.bind(service.configService);
    vi.spyOn(service.configService, 'get').mockImplementation((key: any) =>
      key === 'CHATWOOT' ? { ...get(key), MESSAGE_READ: true } : get(key),
    );
    const answer = (id: number) =>
      service.receiveWebhook(instance, {
        event: 'message_created',
        message_type: 'outgoing',
        content: 'hello',
        id: 70,
        inbox: { id: 7, name: 'evolution' },
        conversation: { id, meta: { sender: { identifier: phoneJid } }, messages: [{ id: 70 }] },
      });

    await answer(7);
    expect(markMessageAsRead).toHaveBeenCalledTimes(1);
    expect(markMessageAsRead.mock.calls[0][0].readMessages).toEqual([
      { id: 'LAST', fromMe: false, remoteJid: phoneJid },
    ]);

    await answer(8);
    expect(markMessageAsRead).toHaveBeenCalledTimes(1);
  });

  it('marks as read the one that came after another of the same second, already read', async () => {
    const { service, waInstance } = buildService();
    const rows = [
      { id: '1', chatwootIsRead: true, key: { id: 'READ', remoteJid: phoneJid, fromMe: false }, messageTimestamp: 2 },
      { id: '2', chatwootIsRead: null, key: { id: 'NEW', remoteJid: phoneJid, fromMe: false }, messageTimestamp: 2 },
    ];
    service.prismaRepository.message = {
      updateMany: vi.fn(),
      findFirst: vi.fn(async ({ orderBy }: any) => ordered(rows, orderBy)[0]),
    };
    const markMessageAsRead = vi.fn();
    Object.assign(waInstance, { markMessageAsRead, textMessage: vi.fn(async () => ({ key: { id: 'SENT' } })) });
    vi.spyOn(service, 'updateChatwootMessageId').mockResolvedValue(undefined);
    const get = service.configService.get.bind(service.configService);
    vi.spyOn(service.configService, 'get').mockImplementation((key: any) =>
      key === 'CHATWOOT' ? { ...get(key), MESSAGE_READ: true } : get(key),
    );
    await service.receiveWebhook(instance, {
      event: 'message_created',
      message_type: 'outgoing',
      content: 'hello',
      id: 70,
      inbox: { id: 7, name: 'evolution' },
      conversation: { id: 7, meta: { sender: { identifier: phoneJid } }, messages: [{ id: 70 }] },
    });
    expect(markMessageAsRead.mock.calls.map(([{ readMessages }]) => readMessages[0].id)).toEqual(['NEW']);
  });

  const files = ['one', 'two', 'three'].map((name) => ({ data_url: `https://files.example/${name}.pdf` }));
  const sendFiles = async (integration: string) => {
    const { service, waInstance } = buildService();
    Object.assign(waInstance, { integration });
    const warned = vi.spyOn(service, 'onSendMessageError').mockResolvedValue(undefined);
    vi.spyOn(service, 'updateChatwootMessageId').mockResolvedValue(undefined);
    const sent: string[] = [];
    vi.spyOn(service, 'sendAttachment').mockImplementation(async (...args: any[]) => {
      if (args[2].includes('one')) throw { status: 400, message: ['too big'] };
      sent.push(args[2]);
      return { key: { id: 'SENT' } };
    });
    await service.receiveWebhook(instance, {
      event: 'message_created',
      message_type: 'outgoing',
      content: 'hello',
      id: 70,
      inbox: { id: 7, name: 'evolution' },
      conversation: { id: 7, meta: { sender: { identifier: phoneJid } }, messages: [{ id: 70, attachments: files }] },
    });
    return { sent, warned };
  };

  it.each(['WHATSAPP-BUSINESS', 'EVOHUB'])('%s refuses one file, and the others are sent', async (integration) => {
    const { sent, warned } = await sendFiles(integration);
    expect(sent).toEqual(files.slice(1).map(({ data_url }) => data_url));
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it('in WhatsApp Web, what fails ends the message', async () => {
    const { sent, warned } = await sendFiles('WHATSAPP-BAILEYS');
    expect(sent).toEqual([]);
    expect(warned).toHaveBeenCalledTimes(1);
  });
});

describe('who calls the webhook of Chatwoot', () => {
  const accepts = (name: string, stored: object | null, received?: string) => {
    const { service, waInstance } = buildService();
    Object.assign(waInstance, { instanceId: 'instance-id' });
    service.prismaRepository.chatwoot = { findUnique: async () => stored };
    return service.isWebhookAccepted(name, received);
  };

  it('is refused alike without the secret and without Chatwoot', async () => {
    expect(await accepts(instance.instanceName, { webhookSecret: 'one' })).toBe(false);
    expect(await accepts(instance.instanceName, null)).toBe(false);
    expect(await accepts('nobody', null)).toBe(false);
    expect(await accepts('nobody', null, 'one')).toBe(false);
  });

  it('gets in with the secret, and as before when that Chatwoot has none', async () => {
    expect(await accepts(instance.instanceName, { webhookSecret: 'one' }, 'one')).toBe(true);
    expect(await accepts(instance.instanceName, { webhookSecret: null })).toBe(true);
  });
});

describe('after the history is imported', () => {
  it('the recent contacts get their picture, also behind one that Chatwoot refuses', async () => {
    const { service, client } = buildService();
    const jids = ['1', '2', '3'].map((number) => `${number}@s.whatsapp.net`);
    vi.spyOn(service, 'isImportHistoryAvailable').mockReturnValue(true);
    vi.spyOn(chatwootImport, 'getContactsOrderByRecentConversations').mockResolvedValue([
      ...jids.map((identifier, index) => ({ id: index + 1, identifier, phone_number: null })),
      { id: 4, identifier: null, phone_number: null },
    ]);
    // As the database does: the id of a contact is not its address.
    const stored = [jids[0], jids[2]].map((remoteJid) => ({
      id: `row-${remoteJid}`,
      remoteJid,
      profilePicUrl: `https://pictures.example/${remoteJid}`,
    }));
    service.prismaRepository.contact = {
      findMany: vi.fn(async ({ where }: any) =>
        stored.filter((row: any) =>
          Object.entries(where).every(([field, value]: any) => !value?.in || value.in.includes(row[field])),
        ),
      ),
    };
    client.contacts.update.mockRejectedValueOnce(new Error('refused'));
    await service.updateContactAvatarInRecentConversations(instance);
    expect(client.contacts.update.mock.calls.map(([asked]: any) => asked)).toEqual([
      { accountId: 1, id: 1, data: { avatar_url: stored[0].profilePicUrl } },
      { accountId: 1, id: 3, data: { avatar_url: stored[1].profilePicUrl } },
    ]);
  });

  it('each contact counts once in the label of the inbox, in several batches and when imported again', async () => {
    let counted = 0;
    const labelled = new Set<string>();
    const query = vi.fn(async (sql: string, bind: any[]) => {
      if (/UPDATE tags/.test(sql)) counted += bind[1];
      if (/INSERT INTO contacts/.test(sql)) return { rows: [], rowCount: (bind.length - 1) / 3 };
      if (/INSERT INTO taggings/.test(sql)) {
        const missing = bind[2].filter((identifier: string) => !labelled.has(identifier));
        missing.forEach((identifier: string) => labelled.add(identifier));
        return { rows: [], rowCount: missing.length };
      }
      return { rows: /FROM contacts/.test(sql) ? [] : [{ id: 1, user_id: 1, user_type: 'User' }] };
    });
    vi.spyOn(postgresClient, 'getChatwootConnection').mockReturnValue({ query } as any);
    const people = Array.from({ length: 3001 }, (_, n) => ({
      remoteJid: `${50_000 + n}@s.whatsapp.net`,
      pushName: 'Ana',
    }));
    for (let time = 0; time < 2; time++) {
      chatwootImport.addHistoryContacts(instance as any, people as any);
      expect(await chatwootImport.importHistoryContacts(instance as any, provider as any)).toBe(3001);
      expect(counted).toBe(3001);
    }
  });
});
