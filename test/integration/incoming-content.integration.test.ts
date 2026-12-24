import { randomBytes } from 'crypto';
import { proto } from 'baileys';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Delivery, eventually, incoming, ME, seconds, startDelivery, upsert } from '../support/delivery';

const download = vi.hoisted(() => ({ media: vi.fn(async () => Buffer.from('file')) }));
vi.mock('@api/integrations/channel/whatsapp/helpers/incomingMedia.helper', async (original) => ({
  ...((await original()) as any),
  downloadMessageMedia: download.media,
}));

let app: Delivery;
beforeAll(async () => {
  app = await startDelivery();
}, 60_000);
afterAll(() => app?.stop());
afterEach(() => vi.restoreAllMocks());

const ANA = '2001@s.whatsapp.net';
const BEA = '2002@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';

describe('two messages with the same id', () => {
  it('are two messages when two people send them', async () => {
    const phone = await app.start('same-id');
    const ours = { id: 'SHARED', remoteJid: ANA, fromMe: true };
    await phone.emit(upsert({ key: ours, message: { conversation: 'our offer' }, messageTimestamp: seconds() }));

    Object.assign(app.config.get<any>('S3'), { ENABLE: true });
    try {
      const document = { documentMessage: { fileName: 'other.pdf', mimetype: 'application/pdf', mediaKey: 'a2V5' } };
      await phone.emit(upsert(incoming(ANA, document, { key: { id: 'SHARED' } })));
      await phone.emit(upsert(incoming(BEA, 'mine', { key: { id: 'SHARED' } })));
    } finally {
      Object.assign(app.config.get<any>('S3'), { ENABLE: false });
    }

    const own = async () => (await phone.messages()).filter(({ key }) => key.fromMe);
    expect((await phone.messages()).map(({ messageType }) => messageType).sort()).toEqual([
      'conversation',
      'conversation',
      'documentMessage',
    ]);
    expect(await own()).toEqual([expect.objectContaining({ message: { conversation: 'our offer' } })]);

    // What comes later for our message still finds it.
    expect(await phone.service.getMessageForBaileys(ours)).toEqual({ conversation: 'our offer' });
    const edition = { protocolMessage: { key: ours, type: 14, editedMessage: { conversation: 'better offer' } } };
    await phone.emit(upsert(incoming(ANA, edition, { key: { fromMe: true } })));
    expect(await own()).toEqual([
      expect.objectContaining({ message: { conversation: 'better offer' }, status: 'EDITED' }),
    ]);
    // And what its author does with the other one, too.
    const theirs = { id: 'SHARED', remoteJid: BEA, fromMe: false };
    await phone.emit({ 'messages.update': [{ key: theirs, update: { message: null } }] });
    const rows = await phone.messages();
    expect(rows.filter(({ status }) => status === 'DELETED').map(({ key }) => key.remoteJid)).toEqual([BEA]);
  });

  it('are told apart when we edit or delete ours', async () => {
    const phone = await app.start('same-id-ours');
    await phone.emit(upsert(incoming(BEA, 'theirs', { key: { id: 'SHARED' } })));
    const ours = { id: 'SHARED', remoteJid: ANA, fromMe: true };
    await phone.emit(upsert({ key: ours, message: { conversation: 'ours' }, messageTimestamp: seconds() }));
    const notice = (type: number) => ({
      key: { ...ours, id: `N${type}` },
      message: { protocolMessage: { key: ours, type } },
    });

    phone.socket.sendMessage.mockResolvedValueOnce(notice(14));
    await phone.service.updateMessage({ number: ANA, key: ours, text: 'ours, better' });
    const texts = async () => (await phone.messages()).map(({ message }) => message.conversation).sort();
    expect(await texts()).toEqual(['ours, better', 'theirs']);

    phone.socket.sendMessage.mockResolvedValueOnce(notice(0));
    await phone.service.deleteMessage(ours);
    expect(await texts()).toEqual(['theirs']);
  });

  it('leave the only one that is stored alone when it is about the other', async () => {
    const phone = await app.start('same-id-alone');
    const [toAna, ofBea] = [
      { id: 'OURS', remoteJid: ANA, fromMe: true },
      { id: 'THEIRS', remoteJid: BEA, fromMe: false },
    ];
    await phone.emit(upsert({ key: toAna, message: { conversation: 'for Ana' }, messageTimestamp: seconds() }));
    await phone.emit(upsert(incoming(BEA, 'of Bea', { key: { id: 'THEIRS' } })));

    // Another device of ours edits and deletes a message to Ana that was never stored.
    const never = { ...toAna, id: 'THEIRS' };
    const edition = { protocolMessage: { key: never, type: 14, editedMessage: { conversation: 'changed' } } };
    await phone.emit(upsert(incoming(ANA, edition, { key: { fromMe: true } })));
    await phone.emit({ 'messages.update': [{ key: never, update: { message: null } }] });
    // Bea receives a message with the id of the one to Ana, and asks for it again.
    const toBea = { ...toAna, remoteJid: BEA };
    await phone.emit({ 'messages.update': [{ key: toBea, update: { status: 4 } }] });
    expect(await phone.service.getMessageForBaileys(toBea)).toBeUndefined();
    expect(await phone.service.getMessageForBaileys(toAna)).toEqual({ conversation: 'for Ana' });

    expect((await phone.messages()).map(({ message, status }) => [message.conversation, status]).sort()).toEqual([
      ['for Ana', expect.not.stringMatching(/READ|DELETED|EDITED/)],
      ['of Bea', expect.not.stringMatching(/DELETED|EDITED/)],
    ]);
    const read = () => phone.hooks('messages.update').filter(({ status }: any) => status === 'READ');
    await phone.heard(() => expect(read().map(({ messageId }: any) => messageId)).toEqual([undefined]));
    // The deletion of Bea does reach hers.
    await phone.emit({ 'messages.update': [{ key: ofBea, update: { message: null } }] });
    expect((await phone.messages()).filter(({ status }) => status === 'DELETED')).toHaveLength(1);
  });

  it('do not mark as read the one of another chat', async () => {
    const phone = await app.start('same-id-read');
    await phone.emit(upsert(incoming(BEA, 'before', { key: { id: 'BEFORE' } })));
    await phone.emit(upsert(incoming(BEA, 'of Bea', { key: { id: 'SHARED' } })));
    const statuses = async () => (await phone.messages()).map(({ status }) => status);
    const before = await statuses();
    // As WhatsApp sends it: the participant is whoever read.
    const key = { id: 'SHARED', remoteJid: GROUP, participant: ME.id, fromMe: true };
    const receipt = { userJid: ME.id, readTimestamp: seconds() };
    await phone.emit({ 'message-receipt.update': [{ key, receipt }] });
    expect(await statuses()).toEqual(before);
    expect(before).not.toContain('READ');
  });

  it('are told apart in Chatwoot too', async () => {
    const phone = await app.start('same-id-chatwoot');
    const config = app.config.get<any>('CHATWOOT');
    const deleted = vi.fn(async () => undefined);
    const created = vi.fn(async (_data: any) => ({ id: 9 }));
    const chatwoot = phone.service.chatwootService;
    vi.spyOn(chatwoot, 'clientCw').mockResolvedValue({ messages: { create: created, delete: deleted } });
    vi.spyOn(chatwoot, 'waMonitor', 'get').mockReturnValue({
      waInstances: { [phone.service.instance.name]: phone.service },
    });
    chatwoot.provider = { accountId: 1 };
    await phone.emit(upsert(incoming(ANA, 'of Ana', { key: { id: 'SHARED' } })));
    await phone.emit(upsert(incoming(BEA, 'of Bea', { key: { id: 'SHARED' } })));
    for (const [n, { id }] of (await phone.messages()).entries()) {
      const chatwootConversationId = n + 1;
      await app.db.message.update({ where: { id }, data: { chatwootMessageId: n + 1, chatwootConversationId } });
    }
    const ofBea = (await phone.messages()).find(({ key }) => key.remoteJid === BEA);
    Object.assign(config, { ENABLED: true, MESSAGE_DELETE: true });
    phone.service.localChatwoot.enabled = true;
    try {
      const key = { id: 'SHARED', remoteJid: BEA, fromMe: false };
      const edition = { protocolMessage: { key, type: 14, editedMessage: { conversation: 'better' } } };
      await phone.emit(upsert(incoming(BEA, edition)));
      await eventually(() => expect(created).toHaveBeenCalledTimes(1));
      expect(created.mock.calls[0][0]).toMatchObject({
        conversationId: ofBea.chatwootConversationId,
        data: { content_attributes: { in_reply_to: ofBea.chatwootMessageId } },
      });
      await phone.emit({ 'messages.update': [{ key, update: { message: null } }] });
      await eventually(() => expect(deleted).toHaveBeenCalledTimes(1));
    } finally {
      Object.assign(config, { ENABLED: false, MESSAGE_DELETE: false });
      phone.service.localChatwoot.enabled = false;
    }
    expect(deleted.mock.calls).toEqual([[expect.objectContaining({ messageId: ofBea.chatwootMessageId })]]);
    expect((await phone.messages()).map(({ message, status }) => [message.conversation, status])).toEqual([
      ['of Ana', expect.not.stringMatching('DELETED')],
    ]);
  });

  it('are both announced when two people of a group send them', async () => {
    const phone = await app.start('same-id-group');
    const by = (participant: string) => ({ key: { id: 'SHARED', remoteJid: GROUP, participant } });
    await phone.emit(upsert(incoming(GROUP, 'of Ana', by(ANA)), incoming(GROUP, 'of Bea', by(BEA))));
    await phone.emit(upsert(incoming(GROUP, 'of Bea', by(BEA))));
    expect((await phone.messages()).map(({ message }) => message.conversation).sort()).toEqual(['of Ana', 'of Bea']);
    await phone.heard(() => expect(phone.hooks('messages.upsert')).toHaveLength(2));
  });

  it('do not let the notice of one hide the deletion of the other', async () => {
    const phone = await app.start('same-id-notice');
    await phone.emit(upsert(incoming(BEA, 'of Bea', { key: { id: 'THEIRS' } })));
    const notice = { protocolMessage: { key: { id: 'NOTHING', remoteJid: ANA, fromMe: false }, type: 0 } };
    await phone.emit(upsert(incoming(ANA, notice, { key: { id: 'THEIRS' } })));
    const key = { id: 'THEIRS', remoteJid: BEA, fromMe: false };
    await phone.emit({ 'messages.update': [{ key, update: { message: null } }] });
    expect((await phone.messages()).map(({ status }) => status)).toEqual(['DELETED']);
  });

  it('are one when WhatsApp delivers it again, by the phone or by the LID', async () => {
    const phone = await app.start('again');
    phone.socket.signalRepository.lidMapping.getPNForLID = async () => ANA;
    const inGroup = { remoteJid: GROUP, participant: '55@lid' };
    await phone.emit(upsert(incoming(ANA, 'one', { key: { id: 'AGAIN' } })));
    await phone.emit(upsert(incoming('55@lid', 'one', { key: { id: 'AGAIN' } })));
    await phone.emit(upsert(incoming(GROUP, 'two', { key: { id: 'GROUP-AGAIN', ...inGroup } })));
    phone.service.baileysCache.get = async () => undefined;
    await phone.emit(upsert(incoming(GROUP, 'two', { key: { id: 'GROUP-AGAIN', ...inGroup } })));
    expect((await phone.messages()).map(({ key }) => key.id).sort()).toEqual(['AGAIN', 'GROUP-AGAIN']);
  });
});

it('takes no orders from the text of a message', async () => {
  const phone = await app.start('orders');
  phone.socket.fetchMessageHistory = vi.fn(async () => 'ID');
  phone.socket.requestPlaceholderResend = vi.fn(async () => 'ID');
  await phone.emit(upsert(incoming(ANA, 'onDemandHistSync'), incoming(ANA, 'requestPlaceholder')));
  expect(phone.socket.fetchMessageHistory).not.toHaveBeenCalled();
  expect(phone.socket.requestPlaceholderResend).not.toHaveBeenCalled();
  expect(await phone.messages()).toHaveLength(2);
});

it('does not tell an instance about a group that only another one is in', async () => {
  const [member, outsider] = [await app.start('member'), await app.start('outsider')];
  outsider.socket.groupMetadata.mockRejectedValue({ output: { statusCode: 403 }, message: 'forbidden' });
  const ask = async (phone: any) => (await phone.post('/chat/whatsappNumbers', { numbers: [GROUP] })).body[0];
  expect(await ask(member)).toMatchObject({ exists: true, name: 'Team' });
  expect(await ask(outsider)).toMatchObject({ exists: false });
  expect((await ask(outsider)).name).toBeUndefined();
  // The member does not ask WhatsApp again.
  expect(await ask(member)).toMatchObject({ exists: true });
  expect(member.socket.groupMetadata).toHaveBeenCalledTimes(1);
});

it('names whoever receives a message of ours, never our own account', async () => {
  const phone = await app.start('own-alt');
  phone.socket.signalRepository.lidMapping.getPNForLID = async (lid: string) => (lid === '55@lid' ? ANA : undefined);
  const ours = (id: string, remoteJid: string, remoteJidAlt: string) =>
    incoming(remoteJid, 'hola', { key: { id, fromMe: true, remoteJidAlt } });
  const own = '1000@s.whatsapp.net';
  await phone.emit(upsert(ours('KNOWN', '55@lid', own), ours('UNKNOWN', '56@lid', own), ours('RIGHT', '57@lid', BEA)));
  await phone.emit(upsert(ours('MYSELF', '9000@lid', own)));
  await phone.heard(() => expect(phone.hooks('messages.upsert')).toHaveLength(4));
  const chats = Object.fromEntries(phone.hooks('messages.upsert').map(({ key }) => [key.id, key.remoteJid]));
  expect(chats).toEqual({ KNOWN: ANA, UNKNOWN: '56@lid', RIGHT: BEA, MYSELF: own });
});

it('handles an order of the catalog once in each instance', async () => {
  const [one, other] = [await app.start('order-one'), await app.start('order-other')];
  const read = (phone: any) =>
    phone.service.chatwootService.getMessageContent({ orderMessage: { orderId: 'ORDER', itemCount: 1 } });
  expect(read(one)).toBeDefined();
  expect(read(one)).toBeUndefined();
  expect(read(other)).toBeDefined();
});

describe('an encrypted edition', () => {
  const lib = '../../node_modules/baileys/lib/Utils';
  const own = '1000@s.whatsapp.net';
  const uses = { 1: 'Event Edit', 2: 'Message Edit', 4: 'Poll Edit' };

  /** What the phone of `author` sends, through the real Baileys: its upsert, and what it decrypts from it. */
  async function edit(phone: any, target: any, author: string, type: 1 | 2 | 4, edited: any, secret: Buffer) {
    const { messageSecretCrypto } = await import(`${lib}/message-secret-crypto.js`);
    const { default: processMessage } = await import(`${lib}/process-message.js`);
    const iv = randomBytes(12);
    const content = proto.Message.encode({
      protocolMessage: { key: target, type: 14, editedMessage: edited },
    }).finish();
    const names = { originalSender: author, addonSender: author };
    const encPayload = messageSecretCrypto.encryptAddon(content, secret, iv, target.id, names, uses[type]);
    const envelope = incoming(
      target.remoteJid,
      { secretEncryptedMessage: { targetMessageKey: { ...target }, encPayload, encIv: iv, secretEncType: type } },
      { key: { fromMe: target.fromMe, participant: target.participant } },
    );
    await phone.emit(upsert(envelope));
    const updates: any[] = [];
    await processMessage(envelope, {
      ev: { emit: (event: string, data: any) => event === 'messages.update' && updates.push(...data) },
      creds: { me: ME, accountSettings: {} },
      signalRepository: { lidMapping: phone.socket.signalRepository.lidMapping },
      keyStore: { get: async () => ({}), set: async () => undefined, transaction: (run: any) => run() },
      getMessage: (key: any) => phone.service.getMessageForBaileys(key),
      options: {},
    });
    if (updates.length) await phone.emit({ 'messages.update': updates });
    return updates;
  }

  const editions = (phone: any) => phone.hooks('messages.edited').map((notice: any) => notice.key.id);

  it.each([
    ['of a contact', { remoteJid: ANA, fromMe: false }, ANA],
    ['of ours', { remoteJid: ANA, fromMe: true }, own],
    ['of somebody in a group', { remoteJid: GROUP, fromMe: false, participant: ANA }, ANA],
    ['of ours in a group', { remoteJid: GROUP, fromMe: true, participant: own }, own],
  ])('%s changes the message, twice in a row', async (_who, where, author) => {
    const key = { ...where, id: 'ORIGINAL' };
    const phone = await app.start(`encrypted-${key.fromMe}-${key.remoteJid}`);
    const secret = randomBytes(32);
    const message = { conversation: 'first', messageContextInfo: { messageSecret: secret } };
    await phone.emit(upsert({ ...incoming(key.remoteJid), key, message }));

    expect(await edit(phone, key, author, 2, { conversation: 'second' }, secret)).toHaveLength(1);
    expect(await edit(phone, key, author, 2, { extendedTextMessage: { text: 'third' } }, secret)).toHaveLength(1);

    const rows = await phone.messages();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'EDITED', message: { conversation: 'third' } });
    await phone.heard(() => expect(editions(phone)).toEqual(['ORIGINAL', 'ORIGINAL']));
    expect(phone.hooks('messages.upsert')).toHaveLength(1);
  });

  it.each([
    ['an event', 1 as const, { eventMessage: { name: 'before' } }, { eventMessage: { name: 'after' } }],
    ['a poll', 4 as const, { pollCreationMessage: { name: 'before' } }, { pollCreationMessage: { name: 'after' } }],
  ])('changes %s', async (_what, type, before, after) => {
    const phone = await app.start(`encrypted-${type}`);
    const secret = randomBytes(32);
    const key = { remoteJid: ANA, fromMe: false, id: 'ORIGINAL' };
    const message = { ...before, messageContextInfo: { messageSecret: secret } };
    await phone.emit(upsert({ ...incoming(ANA), key, message }));
    await edit(phone, key, ANA, type, after, secret);
    const rows = await phone.messages();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'EDITED', message: after });
    expect(rows[0].message.messageContextInfo.messageSecret).toBe(secret.toString('base64'));
  });

  it('that comes in the same batch as the message changes it all the same', async () => {
    const phone = await app.start('encrypted-batch');
    const { makeEventBuffer } = await import(`${lib}/event-buffer.js`);
    const { MessageSecretStore } = await import(`${lib}/message-secret-store.js`);
    const keys = { get: async () => ({}), set: async () => undefined };
    const logger = { debug: () => undefined, trace: () => undefined, warn: () => undefined };
    phone.socket.messageSecretStore = new MessageSecretStore(keys, () => ME.id, logger, undefined);
    const secret = randomBytes(32);
    const original = incoming(
      ANA,
      { conversation: 'first', messageContextInfo: { messageSecret: secret } },
      { key: { id: 'TOGETHER' } },
    );
    const target = { ...original.key };
    phone.socket.messageSecretStore.rememberMessages([original]);
    const envelope = incoming(ANA, { secretEncryptedMessage: { targetMessageKey: target, secretEncType: 2 } });

    // The real buffer of Baileys, as after being offline: it merges the edition with the message.
    const buffer = makeEventBuffer(logger);
    const batches: any[] = [];
    buffer.process((events: any) => void batches.push(events));
    buffer.buffer();
    buffer.emit('messages.upsert', upsert(original)['messages.upsert']);
    buffer.emit('messages.upsert', upsert(envelope)['messages.upsert']);
    const edited = { editedMessage: { message: { conversation: 'second' } } };
    buffer.emit('messages.update', [{ key: target, update: { message: edited, messageTimestamp: seconds() } }]);
    buffer.flush();
    expect(batches.map((events) => Object.keys(events))).toEqual([['messages.upsert']]);
    for (const events of batches) await phone.emit(events);

    const rows = await phone.messages();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'EDITED', message: { conversation: 'second' } });
    const kept: any = await phone.service.getMessageForBaileys(target);
    expect(Buffer.from(kept.messageContextInfo.messageSecret)).toEqual(secret);
    await phone.heard(() => expect(editions(phone)).toEqual(['TOGETHER']));
    expect(phone.service.encryptedEditions.size).toBe(0);
  });

  it('that never gets its content does not stay for ever', async () => {
    const phone = await app.start('edition-flood');
    const lost = Array.from({ length: 150 }, (_, n) =>
      incoming(ANA, { secretEncryptedMessage: { targetMessageKey: { id: `T${n}` }, secretEncType: 2 } }),
    );
    await phone.emit(upsert(...lost));
    expect(phone.service.encryptedEditions.size).toBe(100);
  });

  it('by somebody else changes nothing', async () => {
    const phone = await app.start('encrypted-foreign');
    const secret = randomBytes(32);
    const key = { remoteJid: GROUP, fromMe: false, participant: ANA, id: 'ORIGINAL' };
    const message = { conversation: 'first', messageContextInfo: { messageSecret: secret } };
    await phone.emit(upsert({ ...incoming(GROUP), key, message }));
    await edit(phone, { ...key, participant: BEA }, BEA, 2, { conversation: 'forged' }, secret);
    expect(await phone.messages()).toEqual([expect.objectContaining({ messageType: 'conversation' })]);
    expect((await phone.message('ORIGINAL')).message.conversation).toBe('first');
  });
});
