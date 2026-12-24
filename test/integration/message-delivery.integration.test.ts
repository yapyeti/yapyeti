import { makeEventBuffer } from 'baileys';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { isDatabaseDown } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';

import { type Delivery, eventually, incoming, seconds, startDelivery, upsert } from '../support/delivery';

let app: Delivery;
beforeAll(async () => {
  app = await startDelivery();
});
afterAll(() => app?.stop());

const ANA = '2001@s.whatsapp.net';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const video = { videoMessage: { mimetype: 'video/mp4', url: 'https://mmg.example.test/v', mediaKey: 'a2V5' } };
const audio = { audioMessage: { mimetype: 'audio/ogg', url: 'https://mmg.example.test/a', mediaKey: 'a2V5' } };
const ids = (list: any[]) => list.map((item) => item.key.id);

/** The service does not wait for its webhooks: what `check` expects arrives, and nothing else comes behind it. */
async function settled(check: () => void) {
  await eventually(check, 10_000);
  await wait(500);
  check();
}
/** After an outage: the storage waits up to five seconds between two tries, so the next one can be that far. */
const stored = (check: () => Promise<void>) => eventually(check, 10_000);
const expectHooks = (read: () => any[], expected: any[]) => settled(() => expect(read()).toEqual(expected));
const editions = (phone: any) => () =>
  phone.hooks('messages.edited').map((hook: any) => hook.editedMessage.conversation);

/** Every message reached the webhook once and the database once. The webhooks do not wait for each other: any order. */
async function expectDelivered(phone: any, messages: any[]) {
  const expected = ids(messages).sort();
  await settled(() => expect(ids(phone.hooks('messages.upsert')).sort()).toEqual(expected));
  expect(ids(await phone.messages()).sort()).toEqual(expected);
}

it('delivers an ordinary batch once', async () => {
  const phone = await app.start('ordinary');
  const batch = [incoming(ANA), incoming(ANA), incoming('team@g.us', 'hola', { key: { participant: ANA } })];
  await phone.emit(upsert(...batch));
  await expectDelivered(phone, batch);
});

describe('a side step that fails does not lose the message', () => {
  it('keeps a video that is not stored in S3, and the rest of its batch', async () => {
    const phone = await app.start('video');
    Object.assign(app.config.get<any>('S3'), { ENABLE: true, SAVE_VIDEO: false });
    try {
      const batch = [incoming(ANA, video), incoming(ANA, 'after the video')];
      await phone.emit(upsert(...batch));
      await expectDelivered(phone, batch);
    } finally {
      Object.assign(app.config.get<any>('S3'), { ENABLE: false });
    }
  });

  it('keeps a message that cannot be marked as read', async () => {
    const phone = await app.start('read');
    phone.service.localSettings.readMessages = true;
    phone.socket.readMessages.mockRejectedValue(new Error('Timed Out'));
    const batch = [incoming(ANA), incoming(ANA)];
    await phone.emit(upsert(...batch));
    await expectDelivered(phone, batch);
  });

  it('keeps a voice note whose transcription fails', async () => {
    const phone = await app.start('transcription');
    Object.assign(app.config.get<any>('OPENAI'), { ENABLED: true });
    const creds = await app.db.openaiCreds.create({ data: { instanceId: phone.id, name: 'c', apiKey: 'k' } });
    await app.db.openaiSetting.create({
      data: { instanceId: phone.id, openaiCredsId: creds.id, speechToText: true },
    });
    phone.service.openaiService.speechToText = vi.fn(async () => {
      throw new Error('Request failed with status code 429');
    });
    try {
      const batch = [incoming(ANA, audio)];
      await phone.emit(upsert(...batch));
      await expectDelivered(phone, batch);
    } finally {
      Object.assign(app.config.get<any>('OPENAI'), { ENABLED: false });
    }
  });

  it('announces a stored message when counting the unread ones fails', async () => {
    const phone = await app.start('count');
    phone.service.updateChatUnreadMessages = vi.fn(async () => {
      throw new Error('deadlock detected');
    });
    const batch = [incoming(ANA)];
    await phone.emit(upsert(...batch));
    await expectDelivered(phone, batch);
  });
});

describe('a short database outage', () => {
  it('delivers everything that arrived meanwhile, once', async () => {
    const phone = await app.start('outage');
    const before = incoming(ANA, 'before');
    await phone.emit(upsert(before));

    const during = [incoming(ANA, 'one'), incoming(ANA, 'two'), incoming(ANA, 'three')];
    app.database.cut();
    for (const message of during) phone.raise(upsert(message));
    const edition = { protocolMessage: { key: before.key, type: 14, editedMessage: { conversation: 'edited' } } };
    phone.raise(upsert(incoming(ANA, edition)));
    phone.raise({ 'messages.update': [{ key: before.key, update: { status: 4 } }] });
    phone.raise({ 'presence.update': { id: ANA, presences: {} } });
    await wait(2000);
    app.database.restore();

    await phone.settle();
    await expectDelivered(phone, [before, ...during]);
    expect((await phone.message(before.key.id)).message).toEqual({ conversation: 'edited' });
    await settled(() => {
      expect(phone.hooks('messages.edited')).toHaveLength(1);
      expect(phone.hooks('messages.update')).toEqual([
        expect.objectContaining({ keyId: before.key.id, status: 'READ' }),
      ]);
      expect(phone.hooks('presence.update')).toHaveLength(1);
    });
  });

  it('reconnects after a close, even if the first attempts still find no database', async () => {
    const phone = await app.start('reconnect');
    app.database.cut();
    phone.raise(upsert(incoming(ANA, 'waiting for the database')));
    phone.raise({
      'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode: 428 } } } },
    });
    // The first attempt comes three seconds after the close.
    await wait(4500);
    expect(phone.processors).toHaveLength(1);
    app.database.restore();

    await eventually(() => expect(phone.processors).toHaveLength(2), 12_000);
  });

  it('does not connect without its proxy and webhook settings', async () => {
    const phone = await app.start('settings-first');
    const read = vi.spyOn(phone.service, 'loadProxy').mockRejectedValueOnce(new Error('Connection terminated'));
    const createClient = vi.spyOn(phone.service, 'createClient');
    await expect(phone.service.connectToWhatsapp()).rejects.toBeDefined();
    expect(createClient).not.toHaveBeenCalled();
    read.mockRestore();
    await phone.service.connectToWhatsapp();
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it('stores the closed state once the database is back', async () => {
    const phone = await app.start('closed-state');
    // Reconnecting has its own test, and here it would replace the state still to be stored.
    phone.service.scheduleReconnect = vi.fn();
    app.database.cut();
    phone.raise({
      'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode: 428 } } } },
    });
    await wait(500);
    app.database.restore();
    const row = () => app.db.instance.findUnique({ where: { id: phone.id } });
    await stored(async () => expect((await row()).connectionStatus).toBe('close'));
  });

  it('recognises a refused connection and one closed during a query', async () => {
    const running = app.db.$queryRaw`SELECT pg_sleep(5)`.catch((error: unknown) => error);
    await wait(200);
    app.database.cut();
    const refused = await app.db.$queryRaw`SELECT 1`.catch((error: unknown) => error);
    const refusedModel = await app.db.instance.findFirst().catch((error: unknown) => error);
    const interrupted = await running;
    app.database.restore();
    expect([interrupted, refused, refusedModel].map(isDatabaseDown)).toEqual([true, true, true]);
  });

  it('goes on with the other updates and events when one fails', async () => {
    const phone = await app.start('one-update');
    const [first, second] = [incoming(ANA), incoming(ANA)];
    await phone.emit(upsert(first, second));
    await phone.emit({
      'messages.update': [
        { key: { ...first.key, remoteJid: 42 }, update: { status: 4 } },
        { key: second.key, update: { status: 4 } },
      ],
      'groups.upsert': [{ id: 'team@g.us', subject: 'Team', participants: [] }],
    });
    await settled(() => {
      expect(phone.hooks('messages.update').map((update) => update.keyId)).toEqual([second.key.id]);
      expect(phone.hooks('groups.upsert')).toHaveLength(1);
    });
  });
});

describe('a message WhatsApp accepted is never answered as an error', () => {
  /** Runs `after` once WhatsApp has taken the next message. */
  const onceAccepted = (phone: any, after: () => void) => {
    const send = phone.socket.sendMessage.getMockImplementation();
    phone.socket.sendMessage.mockImplementationOnce(async (...args: any[]) => {
      const message = await send(...args);
      after();
      return message;
    });
  };

  it('answers 201 when the database goes down right after sending, and stores it later', async () => {
    const phone = await app.start('sent-outage');
    await phone.emit(upsert(incoming(ANA)));
    onceAccepted(phone, app.database.cut);

    const answer = await phone.post('/message/sendText', { number: ANA, text: 'sent once', linkPreview: false });
    app.database.restore();

    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const { id } = answer.body.key;
    await stored(async () => expect((await phone.message(id))?.message).toEqual({ conversation: 'sent once' }));
    expect((await phone.messages()).filter((row) => row.key.id === id)).toHaveLength(1);
    await settled(() => expect(ids(phone.hooks('send.message'))).toEqual([id]));
  });

  it('answers 201 when the database refuses the row', async () => {
    const phone = await app.start('sent-refused');
    const send = phone.socket.sendMessage.getMockImplementation();
    phone.socket.sendMessage.mockImplementationOnce(async (jid: string, content: any) => ({
      ...(await send(jid, content)),
      messageTimestamp: 3_000_000_000,
    }));
    const answer = await phone.post('/message/sendText', { number: ANA, text: 'sent', linkPreview: false });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    await settled(() => expect(ids(phone.hooks('send.message'))).toEqual([answer.body.key.id]));
  });

  it('answers 201 when the transcription of a sent voice note fails', async () => {
    const phone = await app.start('sent-transcription');
    Object.assign(app.config.get<any>('OPENAI'), { ENABLED: true });
    const creds = await app.db.openaiCreds.create({ data: { instanceId: phone.id, name: 'sent', apiKey: 'k2' } });
    await app.db.openaiSetting.create({ data: { instanceId: phone.id, openaiCredsId: creds.id, speechToText: true } });
    phone.service.openaiService.speechToText = vi.fn(async () => {
      throw new Error('Request failed with status code 429');
    });
    try {
      const body = { number: ANA, audio: Buffer.from('voice note').toString('base64'), encoding: false };
      const answer = await phone.post('/message/sendWhatsAppAudio', body);
      expect(answer.status, JSON.stringify(answer.body)).toBe(201);
      await eventually(async () => expect(await phone.message(answer.body.key.id)).toBeTruthy());
    } finally {
      Object.assign(app.config.get<any>('OPENAI'), { ENABLED: false });
    }
  });

  it('returns and announces a sent file that could not be read back for S3', async () => {
    const phone = await app.start('sent-media');
    Object.assign(app.config.get<any>('S3'), { ENABLE: true });
    phone.service.getBase64FromMediaMessage = vi.fn(async () => null);
    phone.service.hasValidMediaContent = () => true;
    try {
      const body = { number: ANA, audio: Buffer.from('voice note').toString('base64'), encoding: false };
      const answer = await phone.post('/message/sendWhatsAppAudio', body);
      expect(answer.body.key?.id).toMatch(/^OUT-/);
      await settled(() => expect(ids(phone.hooks('send.message'))).toEqual([answer.body.key.id]));
    } finally {
      Object.assign(app.config.get<any>('S3'), { ENABLE: false });
    }
  });

  it('answers an edit and a deletion that WhatsApp took while the database was going down', async () => {
    const phone = await app.start('sent-changes');
    const text = (value: string) => ({ number: ANA, text: value, linkPreview: false });
    const { key } = (await phone.post('/message/sendText', text('first'))).body;

    onceAccepted(phone, app.database.cut);
    const edited = await phone.post('/chat/updateMessage', { ...text('second'), key });
    app.database.restore();
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    await stored(async () => expect((await phone.message(key.id)).message).toEqual({ conversation: 'second' }));

    onceAccepted(phone, app.database.cut);
    const deleted = await phone.service.deleteMessage(key);
    app.database.restore();
    expect(deleted.key.id).toMatch(/^OUT-/);
    await stored(async () => expect(await phone.message(key.id)).toBeNull());
    await settled(() => expect(phone.hooks('messages.delete')).toHaveLength(1));
  });
});

/** What Baileys raises when somebody deletes a message for everyone. */
const revoke = (message: any) => {
  const key = { ...message.key, id: `REVOKE-${message.key.id}` };
  const protocolMessage = { key: { ...message.key }, type: 0 };
  return [
    upsert({ key, message: { protocolMessage }, messageTimestamp: seconds() }),
    { 'messages.update': [{ key: { ...message.key }, update: { message: null as any, messageStubType: 1, key } }] },
  ];
};
/** What Baileys raises when somebody edits a message. */
const edit = (message: any, text: string) => {
  const editedMessage = { conversation: text };
  return [
    upsert({
      key: { ...message.key, id: `EDIT-${message.key.id}` },
      message: { protocolMessage: { key: { ...message.key }, type: 14, editedMessage } },
      messageTimestamp: seconds(),
    }),
    {
      'messages.update': [
        {
          key: { ...message.key },
          update: { message: { editedMessage: { message: editedMessage } }, messageTimestamp: seconds() },
        },
      ],
    },
  ];
};

describe('a message the contact changes or deletes', () => {
  it('is announced and stored as deleted, not as an empty edition', async () => {
    const phone = await app.start('revoke');
    await phone.addChat(ANA);
    const [message, other] = [incoming(ANA, 'wrong chat'), incoming(ANA, 'stays', { messageTimestamp: seconds() - 5 })];
    await phone.emit(upsert(other));
    await phone.emit(upsert(message));
    for (const event of revoke(message)) await phone.emit(event);

    await settled(() => expect(phone.hooks('messages.delete')).toHaveLength(1));
    expect(phone.hooks('messages.delete')[0]).toMatchObject({ id: message.key.id, status: 'DELETED' });
    await expectHooks(() => phone.hooks('messages.edited'), []);
    expect(await phone.message(message.key.id)).toMatchObject({ status: 'DELETED', key: { deleted: true } });
    const changes = await app.db.messageUpdate.findMany({ where: { instanceId: phone.id } });
    expect(changes.map((change: any) => [change.keyId, change.status])).toEqual([[message.key.id, 'DELETED']]);
    expect(await phone.unread(ANA)).toBe(1);

    // A receipt that comes late does not bring it back.
    await phone.emit({ 'messages.update': [{ key: { ...message.key }, update: { status: 4 } }] });
    expect(await phone.message(message.key.id)).toMatchObject({ status: 'DELETED' });
  });

  it('is announced as edited and then as deleted when both come in the same second', async () => {
    const phone = await app.start('edit');
    const message = incoming(ANA, 'first');
    await phone.emit(upsert(message));
    for (const event of edit(message, 'second')) await phone.emit(event);
    expect(await phone.message(message.key.id)).toMatchObject({
      status: 'EDITED',
      message: { conversation: 'second' },
    });
    for (const event of revoke(message)) await phone.emit(event);

    await settled(() => expect(phone.hooks('messages.delete')).toHaveLength(1));
    await expectHooks(editions(phone), ['second']);
    expect(await phone.message(message.key.id)).toMatchObject({ status: 'DELETED' });
  });

  it('never sends the sync keys of the account out', async () => {
    const phone = await app.start('keys');
    const appStateSyncKeyShare = { keys: [{ keyId: { keyId: 'aWQ=' }, keyData: { keyData: 'c2VjcmV0' } }] };
    const share = incoming('1000@s.whatsapp.net', { protocolMessage: { type: 6, appStateSyncKeyShare } });
    const message = incoming(ANA);
    await phone.emit(upsert({ ...share, key: { ...share.key, fromMe: true } }, message));

    await expectDelivered(phone, [message]);
    await expectHooks(() => phone.hooks('messages.edited'), []);
  });
});

describe('read and unread', () => {
  /** What Baileys raises when `by` reads or receives a message in a one-to-one chat. */
  const receipt = (key: any, status: number, by: string, at = seconds()) => ({
    'messages.update': [{ key: { ...key }, update: { status } }],
    'message-receipt.update': [
      { key: { ...key }, receipt: { userJid: by, [status === 3 ? 'receiptTimestamp' : 'readTimestamp']: at } },
    ],
  });
  const TEAM = 'team@g.us';
  const own = { id: '1000@s.whatsapp.net', lid: '9000@lid' };
  const announced = (phone: any) =>
    phone.hooks('chats.upsert').flatMap(([chat]: any[]) => ('unreadMessages' in chat ? [chat.unreadMessages] : []));
  const statuses = async (phone: any) => (await phone.messages()).map((row: any) => row.status);

  it('keeps the unread messages of a contact who receives and reads ours', async () => {
    const phone = await app.start('contact-reads');
    await phone.addChat(ANA);
    const ours = incoming(ANA, 'ours', { key: { fromMe: true }, messageTimestamp: seconds() - 10 });
    await phone.emit(upsert(ours));
    await phone.emit(upsert(incoming(ANA), incoming(ANA)));
    expect(await phone.unread(ANA)).toBe(2);

    await phone.emit(receipt(ours.key, 3, ANA));
    await phone.emit(receipt(ours.key, 4, ANA));

    await settled(() => expect(phone.hooks('messages.update')).toHaveLength(2));
    expect(await phone.unread(ANA)).toBe(2);
    expect((await statuses(phone)).filter((status: string) => status === 'DELIVERY_ACK')).toHaveLength(2);
    await expectHooks(() => announced(phone), []);
  });

  it('counts two messages of the same second, and clears both when we read them', async () => {
    const phone = await app.start('same-second');
    await phone.addChat(ANA);
    const [first, second] = [incoming(ANA), incoming(ANA)];
    await phone.emit(upsert(first));
    await phone.emit(upsert(second));
    expect(await phone.unread(ANA)).toBe(2);

    await phone.emit(receipt(second.key, 4, own.id));
    expect(await statuses(phone)).toEqual(['READ', 'READ']);
    expect(await phone.unread(ANA)).toBe(0);
    await settled(() => expect(announced(phone)).toEqual([0]));
  });

  it('keeps what arrived after the message we read', async () => {
    const phone = await app.start('partly');
    await phone.addChat(ANA);
    const [old, recent] = [incoming(ANA, 'old', { messageTimestamp: seconds() - 60 }), incoming(ANA)];
    await phone.emit(upsert(old, recent));
    await phone.emit({ 'messages.update': [{ key: { ...old.key }, update: { status: 4 } }] });
    expect(await statuses(phone)).toEqual(['READ', 'DELIVERY_ACK']);
    expect(await phone.unread(ANA)).toBe(1);

    // A receipt out of order does not undo it.
    await phone.emit({ 'messages.update': [{ key: { ...old.key }, update: { status: 3 } }] });
    expect(await statuses(phone)).toEqual(['READ', 'DELIVERY_ACK']);
  });

  it('counts the unread ones of each instance apart', async () => {
    const phones = [await app.start('unread-a'), await app.start('unread-b')];
    const messageTimestamp = seconds();
    for (const phone of phones) {
      await phone.addChat(ANA);
      // Every instance of the process shares this cache when it runs on Redis.
      phone.service.baileysCache = phones[0].service.baileysCache;
      await phone.emit(upsert(incoming(ANA, 'hola', { messageTimestamp })));
    }
    expect([await phones[0].unread(ANA), await phones[1].unread(ANA)]).toEqual([1, 1]);
  });

  it('in a group, only our own reading counts', async () => {
    const phone = await app.start('group-reads');
    await phone.addChat(TEAM);
    const message = incoming(TEAM, 'hola', { key: { participant: ANA } });
    await phone.emit(upsert(message));
    const key = { id: message.key.id, remoteJid: TEAM, fromMe: true, participant: ANA };
    const read = (userJid: string) => ({
      'message-receipt.update': [{ key, receipt: { userJid, readTimestamp: seconds() } }],
    });
    await phone.emit(read('2002@s.whatsapp.net'));
    expect(await statuses(phone)).toEqual(['DELIVERY_ACK']);
    expect(await phone.unread(TEAM)).toBe(1);
    await phone.emit(read(own.lid));
    expect(await phone.unread(TEAM)).toBe(0);
  });

  it('adds what WhatsApp reports as new to what was already unread', async () => {
    const phone = await app.start('increment');
    await phone.addChat(ANA);
    for (let i = 0; i < 3; i++) {
      await phone.emit({ ...upsert(incoming(ANA)), 'chats.update': [{ id: ANA, unreadCount: 1 }] });
    }
    await wait(100);
    expect(await phone.unread(ANA)).toBe(3);
  });
});

describe('receipts', () => {
  const update = (id: string, status: number, extra: any = {}) => ({
    'messages.update': [{ key: { id, remoteJid: ANA, fromMe: true, ...extra }, update: { status } }],
  });

  it('are announced for a message that has no row, including the error', async () => {
    const phone = await app.start('no-row');
    await phone.emit(update('UNKNOWN', 3));
    await phone.emit(update('REJECTED', 0));

    await settled(() => expect(phone.hooks('messages.update')).toHaveLength(2));
    // The webhooks do not wait for each other, so the second one can arrive first.
    expect(phone.hooks('messages.update')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ keyId: 'UNKNOWN', remoteJid: ANA, fromMe: true, status: 'DELIVERY_ACK' }),
        expect.objectContaining({ keyId: 'REJECTED', remoteJid: ANA, fromMe: true, status: 'ERROR' }),
      ]),
    );
  });

  it('announces the deletion of a message that has no row', async () => {
    const phone = await app.start('no-row-revoke');
    for (const event of revoke(incoming(ANA, 'x', { key: { id: 'UNKNOWN' } }))) await phone.emit(event);
    await settled(() =>
      expect(phone.hooks('messages.delete')).toMatchObject([{ id: 'UNKNOWN', status: 'DELETED' }]),
    );
  });

  it('announces the ack of a channel post that comes before its row', async () => {
    const phone = await app.start('channel');
    const channel = '120363000000000001@newsletter';
    await phone.emit(update('POST', 2, { remoteJid: channel, server_id: '77' }));
    await settled(() =>
      expect(phone.hooks('messages.update')).toMatchObject([
        { keyId: 'POST', remoteJid: channel, status: 'SERVER_ACK' },
      ]),
    );
  });

  it('of a group announce the reading that comes together with the delivery', async () => {
    const phone = await app.start('group-receipt');
    const key = { id: 'G-1', remoteJid: 'team@g.us', fromMe: true };
    const at = seconds();
    await phone.emit({
      'message-receipt.update': [{ key, receipt: { userJid: ANA, receiptTimestamp: at, readTimestamp: at } }],
    });
    await settled(() => expect(phone.hooks('messages.update')).toHaveLength(2));
    // Each one once, in any order: the webhooks do not wait for each other.
    expect(phone.hooks('messages.update')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ keyId: 'G-1', participant: ANA, status: 'DELIVERY_ACK' }),
        expect.objectContaining({ keyId: 'G-1', participant: ANA, status: 'READ' }),
      ]),
    );
  });
});

describe('what was not done is not answered as done', () => {
  const minutesAgo = (minutes: number) => seconds() - minutes * 60;

  it.each([
    ['of somebody else', { key: { fromMe: false } }, 400],
    ['sent more than 15 minutes ago', { messageTimestamp: minutesAgo(16) }, 400],
    ['already deleted', { deleted: true }, 400],
    ['that does not exist', { missing: true }, 404],
  ])('does not send the edition of a message %s', async (name, { deleted, missing, ...extra }: any, status) => {
    const phone = await app.start(`edit ${name}`.replace(/ /g, '-'));
    const message = incoming(ANA, 'original', { ...extra, key: { fromMe: true, ...extra.key } });
    if (!missing) await phone.emit(upsert(message));
    if (deleted) for (const event of revoke(message)) await phone.emit(event);

    // The caller says it is theirs: the row knows better.
    const answer = await phone.post('/chat/updateMessage', {
      number: ANA,
      text: 'changed',
      key: { ...message.key, fromMe: true },
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(status);
    expect(phone.socket.sendMessage).not.toHaveBeenCalled();
    if (!missing) expect((await phone.message(message.key.id)).message).toEqual({ conversation: 'original' });
  });

  it('counts the 15 minutes from the message, not from its last edition', async () => {
    const phone = await app.start('edit-twice');
    const messageTimestamp = minutesAgo(10);
    const message = incoming(ANA, 'first', { messageTimestamp, key: { fromMe: true } });
    await phone.emit(upsert(message));
    const answer = await phone.post('/chat/updateMessage', { number: ANA, text: 'second', key: message.key });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    for (const event of edit(message, 'second')) await phone.emit(event);
    expect(await phone.message(message.key.id)).toMatchObject({ messageTimestamp, status: 'EDITED' });
  });

  it('marks as played in a chat known by its LID, and refuses when there is nothing to mark', async () => {
    const phone = await app.start('played');
    const play = (key: any) => phone.post('/chat/markMessageAsPlayed', { playedMessages: [key] });
    const key = { id: 'VOICE', remoteJid: '7001@lid', fromMe: false };
    expect((await play(key)).status).toBe(201);
    expect(phone.socket.sendReceipts).toHaveBeenCalledWith([expect.objectContaining(key)], 'played');

    phone.socket.sendReceipts.mockClear();
    expect((await play({ ...key, remoteJid: 'status@broadcast' })).status).toBe(400);
    expect((await play({ ...key, fromMe: true })).status).toBe(400);
    expect(phone.socket.sendReceipts).not.toHaveBeenCalled();
  });

  it('says which contacts did not get a status', async () => {
    const phone = await app.start('status');
    const statusJidList = Array.from({ length: 25 }, (_, i) => `30${10 + i}@s.whatsapp.net`);
    const send = phone.socket.sendMessage.getMockImplementation();
    phone.socket.sendMessage.mockImplementation(async (jid: string, content: any, options: any) => {
      if (options.statusJidList.includes(statusJidList[10])) throw new Error('rejected');
      return send(jid, content);
    });
    const body = { type: 'text', content: 'hi', backgroundColor: '#000000', font: 1, statusJidList };
    const answer = await phone.post('/message/sendStatus', body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    expect(answer.body.failedStatusJidList).toEqual(statusJidList.slice(10, 20));
  });

  it('answers an error when the call could not be offered', async () => {
    const phone = await app.start('call');
    phone.socket.query.mockRejectedValue(new Error('not-authorized'));
    const answer = await phone.post('/call/offer', { number: '2001', callDuration: 1 });
    expect(answer.status, JSON.stringify(answer.body)).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain('.ts');
  });
});

describe('groups', () => {
  const LID = '7001@lid';
  const participantsUpdate = (id: string, action: string, participants: any[]) => ({
    'group-participants.update': { id, author: LID, participants, action },
  });
  const participantsData = async (phone: any) => {
    await settled(() => expect(phone.hooks('group-participants.update')).toHaveLength(1));
    return phone.hooks('group-participants.update')[0].participantsData;
  };

  it('tell the phone of who joined, and never the digits of a LID as if they were one', async () => {
    const phone = await app.start('joined');
    const members = [{ id: LID, phoneNumber: ANA }, { id: '7002@lid' }, { id: '2003@s.whatsapp.net' }];
    phone.socket.groupMetadata.mockResolvedValue({ id: 'joined@g.us', subject: 'Team', participants: members });
    await phone.emit(participantsUpdate('joined@g.us', 'add', members));
    expect(await participantsData(phone)).toEqual([
      { jid: LID, phoneNumber: ANA },
      { jid: '7002@lid', phoneNumber: null },
      { jid: '2003@s.whatsapp.net', phoneNumber: '2003' },
    ]);
  });

  it('tell the phone of who left, even if the group cannot be read', async () => {
    const phone = await app.start('left');
    phone.socket.groupMetadata.mockRejectedValue(new Error('Timed Out'));
    phone.socket.signalRepository.lidMapping.getPNForLID = async (lid: string) =>
      lid === '7002@lid' ? '2002:0@s.whatsapp.net' : undefined;
    await phone.emit(participantsUpdate('left@g.us', 'remove', [{ id: LID, phoneNumber: ANA }, { id: '7002@lid' }]));
    expect(await participantsData(phone)).toEqual([
      { jid: LID, phoneNumber: ANA },
      { jid: '7002@lid', phoneNumber: '2002@s.whatsapp.net' },
    ]);
  });

  it('answer the refreshed list, or the old one while WhatsApp does not answer', async () => {
    const phone = await app.start('stale');
    const group = 'stale@g.us';
    const named = (subject: string) => ({ id: group, subject, participants: [] as any[] });
    const subject = async () => (await phone.service.getGroupMetadataCache(group))?.subject;
    phone.socket.groupMetadata.mockResolvedValue(named('Old'));
    expect(await subject()).toBe('Old');

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 2 * 3600_000);
    try {
      phone.socket.groupMetadata.mockRejectedValueOnce(new Error('Timed Out'));
      expect(await subject()).toBe('Old');
      phone.socket.groupMetadata.mockResolvedValue(named('New'));
      expect(await subject()).toBe('New');
    } finally {
      clock.mockRestore();
    }
  });

  const failure = (message: string, data: any) => Object.assign(new Error(message), { isBoom: true, data, output: {} });
  it.each([
    ['a rate limit', failure('rate-overlimit', 429), 429],
    ['a group we are not in', failure('item-not-found', 404), 404],
    ['no answer', Object.assign(failure('Timed Out', undefined), { output: { statusCode: 408 } }), 503],
  ])('answer %s as what it is when sending', async (name, error, status) => {
    const phone = await app.start(`group ${name}`.replace(/ /g, '-'));
    phone.socket.groupMetadata.mockRejectedValue(error);
    const body = { number: `${status}@g.us`, text: 'hi', linkPreview: false };
    const answer = await phone.post('/message/sendText', body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(status);
    expect(JSON.stringify(answer.body).includes('Group not found')).toBe(status === 404);
    expect(phone.socket.sendMessage).not.toHaveBeenCalled();
    // Asked once: insisting makes the limit last longer.
    expect(phone.socket.groupMetadata).toHaveBeenCalledTimes(1);
  });
});

describe('the name of a contact', () => {
  const named = async (phone: any, remoteJid: string) =>
    (await app.db.contact.findFirst({ where: { instanceId: phone.id, remoteJid } }))?.pushName;

  it('stays when we answer from the phone', async () => {
    const phone = await app.start('name-kept');
    await phone.emit(upsert(incoming(ANA, 'hola', { pushName: 'Ana' })));
    await phone.emit(upsert(incoming(ANA, 'hi', { key: { fromMe: true }, pushName: 'Me' })));
    await phone.emit(upsert(incoming(ANA, 'no name', { pushName: undefined })));
    expect(await named(phone, ANA)).toBe('Ana');
    await settled(() => expect(phone.hooks('contacts.update')).toHaveLength(2));
    expect(phone.hooks('contacts.update').map((contact: any) => contact.pushName)).toEqual(['Ana', 'Ana']);
    // A new name of theirs does count.
    await phone.emit(upsert(incoming(ANA, 'hola', { pushName: 'Ana Maria' })));
    expect(await named(phone, ANA)).toBe('Ana Maria');
  });

  it('of a group is never the one of whoever writes in it', async () => {
    const phone = await app.start('name-group');
    const group = 'named@g.us';
    const from = (participant: string, pushName: string) => incoming(group, 'hola', { key: { participant }, pushName });
    await phone.emit(upsert(from(ANA, 'Ana')));
    expect(await named(phone, group)).toBe('');
    // Once the group is known, its own name.
    phone.socket.groupMetadata.mockResolvedValue({ id: group, subject: 'Team', participants: [] });
    await phone.service.getGroupMetadataCache(group);
    phone.socket.groupMetadata.mockClear();
    await phone.emit(upsert(from('2002@s.whatsapp.net', 'Luisa')));
    expect(await named(phone, group)).toBe('Team');
    expect(phone.socket.groupMetadata).not.toHaveBeenCalled();
  });
});

describe('two sends at once to the same chat, with the human pace on', () => {
  const pace = {
    ...{ readMinMs: 100, readMaxMs: 110, charsPerSecond: 50, variationPct: 5, typingMinMs: 100, typingMaxMs: 110 },
    ...{ shortMinMs: 100, shortMaxMs: 110, gapMinMs: 100, gapMaxMs: 110, maxQueueMs: 30000 },
  };
  const sendLimits = { perMinute: 60, perDay: 2000, unknownPerDay: 100, typingMs: 3000, pace };
  /** A phone where preparing a voice note takes a while, as downloading and converting it does. */
  const slowAudio = async (name: string, prepare: () => Promise<any>) => {
    const phone = await app.start(name, { sendLimits });
    let started: () => void;
    const preparing = new Promise<void>((resolve) => (started = resolve));
    phone.service.processAudio = () => (started(), wait(600).then(prepare));
    const sent = () => phone.socket.sent as string[];
    const voice = () =>
      phone.post('/message/sendWhatsAppAudio', { number: ANA, audio: 'https://a.example.test/a.ogg' });
    const text = (number = ANA) => phone.post('/message/sendText', { number, text: 'after', linkPreview: false });
    return { phone, sent, voice, text, preparing };
  };

  it('leave in the order they were asked for', async () => {
    let otherSent: () => void;
    const other = new Promise<void>((resolve) => (otherSent = resolve));
    // The voice note is ready only after the other chat got its text, which therefore does not wait for it.
    const { phone, sent, voice, text, preparing } = await slowAudio('order', () => other.then(() => Buffer.from('ogg')));
    const send = phone.socket.sendMessage.getMockImplementation();
    phone.socket.sendMessage.mockImplementation(async (jid: string, content: any) => {
      if (jid === '2002@s.whatsapp.net') otherSent();
      return send(jid, content);
    });
    const answers = [voice()];
    await preparing;
    answers.push(text(), text('2002@s.whatsapp.net'));
    for (const answer of await Promise.all(answers)) expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    expect(sent()).toEqual(['2002@s.whatsapp.net text', `${ANA} audio`, `${ANA} text`]);
  });

  it('go on when the first one fails', async () => {
    const { sent, voice, text, preparing } = await slowAudio('order-failed', () => Promise.reject(new Error('bad audio')));
    const first = voice();
    await preparing;
    expect((await text()).status).toBe(201);
    expect((await first).status).toBeGreaterThanOrEqual(400);
    expect(sent()).toEqual([`${ANA} text`]);
  });
});

describe('a message WhatsApp delivers twice', () => {
  it('is announced and answered by the bots once', async () => {
    const phone = await app.start('twice');
    const message = incoming(ANA);
    app.refs.bots.mockClear();
    await phone.emit(upsert(structuredClone(message)));
    await phone.emit(upsert(structuredClone(message)));
    const next = incoming(ANA, 'next');
    await phone.emit(upsert(next));
    await expectDelivered(phone, [message, next]);
    expect(app.refs.bots).toHaveBeenCalledTimes(2);
  });

  it('is announced the second time if the first one could not be stored', async () => {
    const phone = await app.start('twice-failed');
    const message = incoming(ANA);
    // The column does not take this number, so the database refuses the row.
    await phone.emit(upsert({ ...structuredClone(message), messageTimestamp: 9_999_999_999 }));
    expect(await phone.messages()).toEqual([]);
    await expectHooks(() => phone.hooks('messages.upsert'), []);
    await phone.emit(upsert(structuredClone(message)));
    await expectDelivered(phone, [message]);
  });

  it('is announced by each instance that receives it', async () => {
    const phones = [await app.start('both-a'), await app.start('both-b')];
    const message = incoming('team@g.us', 'hola', { key: { participant: ANA } });
    for (const phone of phones) {
      phone.service.baileysCache = phones[0].service.baileysCache;
      await phone.emit(upsert(structuredClone(message)));
      await expectDelivered(phone, [message]);
    }
  });
});

describe('what the reviewers found', () => {
  const TEAM = 'team@g.us';
  const BEA = '2002@s.whatsapp.net';
  const text = (number: string) => ({ number, text: 'answer', linkPreview: false });
  /** A deletion or an edition of `message` raised by whoever `by` says. */
  const by = (events: any[], sender: any) =>
    JSON.parse(JSON.stringify(events), (name, value) =>
      name === 'key' && value?.id ? { ...value, ...sender } : value,
    );

  it('announces the deletion of a message sent and deleted while we were offline', async () => {
    const phone = await app.start('offline-revoke');
    // The real buffer of Baileys: it merges both in one message without content and raises no update.
    const buffer = makeEventBuffer({ debug() {}, trace() {}, warn() {} } as any);
    const merged: any[] = [];
    buffer.process((events: any) => void merged.push(events));
    buffer.buffer();
    const message = incoming(ANA, 'gone');
    const { id } = message.key;
    const other = incoming(ANA, 'stays');
    buffer.emit('messages.upsert', { type: 'notify', messages: [message, other] as any });
    for (const event of revoke(message))
      for (const [name, data] of Object.entries(event)) buffer.emit(name as any, data);
    buffer.flush();
    expect(merged).toHaveLength(1);
    expect(merged[0]['messages.update']).toBeUndefined();

    await phone.emit(merged[0]);
    await expectDelivered(phone, [other]);
    await settled(() =>
      expect(phone.hooks('messages.delete')).toMatchObject([{ id, remoteJid: ANA, status: 'DELETED' }]),
    );
  });

  it.each(['reading', 'answering', 'reading on arrival'])(
    'clears the unread messages by %s from the API',
    async (how) => {
      const phone = await app.start(`api ${how}`.replace(/ /g, '-'));
      phone.service.localSettings.readMessages = how === 'reading on arrival';
      await phone.addChat(ANA);
      const batch = [incoming(ANA), incoming(ANA)];
      await phone.emit(upsert(...batch));
      if (how === 'reading') await phone.post('/chat/markMessageAsRead', { readMessages: [batch[1].key] });
      if (how === 'answering') await phone.post('/message/sendText', text(ANA));
      await eventually(async () => {
        const read = (await phone.messages()).filter((row: any) => !row.key.fromMe).map((row: any) => row.status);
        expect([read, await phone.unread(ANA)]).toEqual([['READ', 'READ'], 0]);
      });
    },
  );

  it('answers a sent voice note even if its transcription never ends', async () => {
    const phone = await app.start('hung-transcription');
    Object.assign(app.config.get<any>('OPENAI'), { ENABLED: true });
    phone.service.transcribe = () => new Promise(() => undefined);
    phone.service.processAudio = async () => Buffer.from('ogg');
    try {
      const audio = { number: ANA, audio: 'https://a.example.test/a.ogg' };
      expect((await phone.post('/message/sendWhatsAppAudio', audio)).status).toBe(201);
      expect(await phone.messages()).toHaveLength(1);
    } finally {
      Object.assign(app.config.get<any>('OPENAI'), { ENABLED: false });
    }
  }, 40_000);

  it('ignores a deletion or an edition of a message by somebody who did not write it', async () => {
    const phone = await app.start('forged');
    phone.socket.groupMetadata.mockResolvedValue({
      id: TEAM,
      subject: 'Team',
      participants: [{ id: ANA }, { id: BEA, admin: 'admin' }],
    });
    const ours = incoming(ANA, 'ours', { key: { fromMe: true } });
    const oursInTeam = incoming(TEAM, 'ours', { key: { fromMe: true, participant: '1000@s.whatsapp.net' } });
    await phone.emit(upsert(ours, oursInTeam));
    for (const change of [revoke, (message: any) => edit(message, 'forged')]) {
      for (const event of by(change(ours), { fromMe: false })) await phone.emit(event);
      for (const event of by(change(oursInTeam), { fromMe: false, participant: ANA })) await phone.emit(event);
    }
    expect((await phone.messages()).map((row: any) => [row.message.conversation, row.status])).toEqual([
      ['ours', null],
      ['ours', null],
    ]);
    await expectHooks(() => [...phone.hooks('messages.delete'), ...phone.hooks('messages.edited')], []);

    // An admin of the group can delete it.
    for (const event of by(revoke(oursInTeam), { fromMe: false, participant: BEA })) await phone.emit(event);
    expect((await phone.message(oursInTeam.key.id)).status).toBe('DELETED');
  });

  it('stores as failed a message whose error comes before its row', async () => {
    const phone = await app.start('early-error');
    const send = phone.socket.sendMessage.getMockImplementation();
    phone.socket.sendMessage.mockImplementation(async (jid: string, content: any) => {
      const message = await send(jid, content);
      await phone.emit({ 'messages.update': [{ key: message.key, update: { status: 0 } }] });
      return message;
    });
    const { body } = await phone.post('/message/sendText', text(ANA));
    await eventually(async () => expect((await phone.message(body.key.id)).status).toBe('ERROR'));
  });

  it('names who wrote a message of a group when it is played or read, and refuses when there is nothing to do', async () => {
    const phone = await app.start('group-played');
    const message = incoming(TEAM, audio, { key: { participant: ANA } });
    await phone.emit(upsert(message));
    const { id } = message.key;
    const key = { id, remoteJid: TEAM, fromMe: false };
    await phone.post('/chat/markMessageAsPlayed', { playedMessages: [key] });
    await phone.post('/chat/markMessageAsRead', { readMessages: [key] });
    const named = [expect.objectContaining({ id, participant: ANA })];
    expect(phone.socket.sendReceipts).toHaveBeenCalledWith(named, 'played');
    expect(phone.socket.readMessages).toHaveBeenCalledWith(named);
    const refused = await phone.post('/chat/markMessageAsRead', { readMessages: [{ ...key, fromMe: true }] });
    expect(refused.status).toBe(400);
    // Nobody knows who wrote this one, so WhatsApp would ignore the receipt.
    const unknown = { ...key, id: 'UNKNOWN' };
    expect((await phone.post('/chat/markMessageAsPlayed', { playedMessages: [unknown] })).status).toBe(400);
    const partly = await phone.post('/chat/markMessageAsRead', { readMessages: [key, unknown] });
    expect([partly.status, partly.body.ignored]).toEqual([201, ['UNKNOWN']]);
  });

  it('delivers a text with a character the database does not take', async () => {
    const phone = await app.start('null-character');
    const message = incoming(ANA, 'a\u0000b', { pushName: 'An\u0000a' });
    await phone.emit(upsert(message));
    await expectDelivered(phone, [message]);
    expect(await phone.message(message.key.id)).toMatchObject({ message: { conversation: 'ab' }, pushName: 'Ana' });
  });

  it('announces once an edition delivered twice', async () => {
    const phone = await app.start('edit-repeated');
    const message = incoming(ANA, 'first');
    await phone.emit(upsert(message));
    for (const event of [...edit(message, 'second'), ...edit(message, 'second')]) await phone.emit(event);
    await expectHooks(editions(phone), ['second']);
  });

  it('keeps unread what arrived between the message we read and the moment we read it', async () => {
    const phone = await app.start('read-between');
    await phone.addChat(ANA);
    const old = incoming(ANA, 'old', { messageTimestamp: seconds() - 60 });
    await phone.emit(upsert(old, incoming(ANA, 'recent', { messageTimestamp: seconds() - 30 })));
    await phone.emit({
      'messages.update': [{ key: { ...old.key }, update: { status: 4 } }],
      'message-receipt.update': [
        { key: { ...old.key }, receipt: { userJid: '1000@s.whatsapp.net', readTimestamp: seconds() } },
      ],
    });
    expect(await phone.unread(ANA)).toBe(1);
  });
});

describe('what the last verification found', () => {
  const history = (chats: any[], messages: any[]) => ({
    'messaging-history.set': { chats, messages, contacts: [] as any[], isLatest: true, syncType: 3 },
  });
  const old = (minutes: number, content: any = 'old') =>
    incoming(ANA, content, { messageTimestamp: seconds() - minutes * 60 });

  it.each([
    [0, 1],
    [2, 3],
  ])('does not count the read messages of the history: %i unread, and one more', async (unreadCount, expected) => {
    const phone = await app.start(`history-${unreadCount}`);
    await phone.emit(history([{ id: ANA, unreadCount }], [old(5), old(4), old(3), old(2), old(1)]));
    await eventually(async () => expect(await phone.messages()).toHaveLength(5));
    await eventually(async () => expect(await phone.unread(ANA)).toBe(unreadCount));
    await phone.emit({ ...upsert(incoming(ANA)), 'chats.update': [{ id: ANA, unreadCount: 1 }] });
    expect(await phone.unread(ANA)).toBe(expected);
  });

  it('stores a message of the history with a character the database does not take', async () => {
    const phone = await app.start('history-null');
    const messages = [old(2, 'a\u0000b'), old(1)];
    await phone.emit(history([], messages));
    await eventually(async () => expect(ids(await phone.messages())).toEqual(ids(messages)));
  });

  it.each(['reading', 'answering'])('clears a chat by %s from the API when messages are not stored', async (how) => {
    const phone = await app.start(`no-rows-${how}`);
    const save = app.config.get<any>('DATABASE').SAVE_DATA;
    Object.assign(save, { NEW_MESSAGE: false });
    try {
      await phone.addChat(ANA);
      const message = incoming(ANA);
      for (const id of [message, incoming(ANA)]) {
        await phone.emit({ ...upsert(id), 'chats.update': [{ id: ANA, unreadCount: 1 }] });
      }
      expect(await phone.unread(ANA)).toBe(2);
      if (how === 'reading') await phone.post('/chat/markMessageAsRead', { readMessages: [message.key] });
      else await phone.post('/message/sendText', { number: ANA, text: 'hi', linkPreview: false });
      await eventually(async () => expect(await phone.unread(ANA)).toBe(0));
    } finally {
      Object.assign(save, { NEW_MESSAGE: true });
    }
  });

  it('delivers the edited text of a message edited while we were offline', async () => {
    const phone = await app.start('offline-edit');
    const buffer = makeEventBuffer({ debug() {}, trace() {}, warn() {} } as any);
    const merged: any[] = [];
    buffer.process((events: any) => void merged.push(events));
    buffer.buffer();
    const message = incoming(ANA, 'first');
    buffer.emit('messages.upsert', { type: 'notify', messages: [message] as any });
    for (const event of edit(message, 'second'))
      for (const [name, data] of Object.entries(event)) buffer.emit(name as any, data);
    buffer.flush();
    await phone.emit(merged[0]);
    await expectDelivered(phone, [message]);
    expect(phone.hooks('messages.upsert')[0]).toMatchObject({
      messageType: 'conversation',
      message: { conversation: 'second' },
    });
  });

  it('keeps the time of a message its contact edits, and repairs an edition that was not stored', async () => {
    const phone = await app.start('edit-time');
    const message = old(5);
    await phone.emit(upsert(message));
    const change = edit(message, 'second');
    const update = vi.spyOn(phone.service, 'retryStorage').mockRejectedValue(new Error('value out of range'));
    await phone.emit(change[0]);
    update.mockRestore();
    await phone.emit(change[0]);
    const { messageTimestamp } = message;
    expect(await phone.message(message.key.id)).toMatchObject({
      messageTimestamp,
      message: { conversation: 'second' },
    });
    await expectHooks(editions(phone), ['second']);
  });

  it('does not go back to an earlier edition, nor bring back a deleted message', async () => {
    const phone = await app.start('edit-again');
    const message = old(5);
    await phone.emit(upsert(message));
    const edition = (text: string, secondsAgo: number) => {
      const [{ 'messages.upsert': event }] = edit(message, text) as any[];
      const [received] = event.messages;
      received.key.id = `EDIT-${text}`;
      received.messageTimestamp = seconds() - secondsAgo;
      return { 'messages.upsert': event };
    };
    const [first, second] = [edition('A', 20), edition('B', 10)];
    for (const event of [first, second, first]) await phone.emit(event);
    expect(await phone.message(message.key.id)).toMatchObject({ status: 'EDITED', message: { conversation: 'B' } });

    for (const event of revoke(message)) await phone.emit(event);
    for (const event of [second, edition('C', 5)]) await phone.emit(event);
    expect((await phone.message(message.key.id)).status).toBe('DELETED');
    await expectHooks(() => editions(phone)().sort(), ['A', 'B']);
  });

  it('clears the unread messages of the history by reading a message that is not stored', async () => {
    const phone = await app.start('history-then-read');
    const save = app.config.get<any>('DATABASE').SAVE_DATA;
    await phone.emit(history([{ id: ANA, unreadCount: 2 }], [old(2), old(1)]));
    await eventually(async () => expect(await phone.unread(ANA)).toBe(2));
    Object.assign(save, { NEW_MESSAGE: false });
    try {
      const message = incoming(ANA);
      await phone.emit(upsert(message));
      await phone.post('/chat/markMessageAsRead', { readMessages: [message.key] });
      await eventually(async () => expect(await phone.unread(ANA)).toBe(0));
    } finally {
      Object.assign(save, { NEW_MESSAGE: true });
    }
  });

  it.each(['c.us', 'hosted'])('still marks as read a chat written with @%s', async (server) => {
    const phone = await app.start(`read-${server.replace('.', '-')}`);
    const key = { id: 'OLD', fromMe: false, remoteJid: ANA.replace('s.whatsapp.net', server) };
    const { status } = await phone.post('/chat/markMessageAsRead', { readMessages: [key] });
    expect(status).toBe(201);
    expect(phone.socket.readMessages).toHaveBeenCalled();
  });
});
