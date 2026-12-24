import { postgresTable } from '@utils/postgresSchema';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Delivery, incoming, ME, startDelivery, upsert } from '../support/delivery';

// The numbers each instance has checked on WhatsApp, with the real service, routes and Postgres.
let app: Delivery;
beforeAll(async () => {
  app = await startDelivery({
    DATABASE_SAVE_IS_ON_WHATSAPP: 'true',
    DATABASE_SAVE_IS_ON_WHATSAPP_DAYS: '7',
    // Nothing here depends on the contacts table, and a big sync spends its time there.
    DATABASE_SAVE_DATA_CONTACTS: 'false',
    CHATWOOT_ENABLED: 'true',
  });
});
afterAll(() => app?.stop());

const DAY = 24 * 60 * 60 * 1000;
const pn = (number: string) => `${number}@s.whatsapp.net`;
const lid = (number: string) => `${number}@lid`;
let started = 0;
/** A phone whose questions to WhatsApp are counted. */
const start = async (name: string, answers: Record<string, string> = {}, instance = {}) => {
  const phone = await app.start(`${name}-${++started}`, instance);
  // As Baileys does, it leaves out the numbers without an account.
  phone.socket.onWhatsApp = vi.fn(async (...jids: string[]) =>
    jids.filter((jid) => !jid.includes('404@')).map((jid) => ({ jid: answers[jid] ?? jid, exists: true })),
  );
  return {
    ...phone,
    asked: () => phone.socket.onWhatsApp.mock.calls.flat() as string[],
    /** Sends a text and returns the address it left for, if it left. */
    send: async (number: string) => {
      phone.socket.sent.length = 0;
      const { status } = await phone.post('/message/sendText', { number, text: 'hola', linkPreview: false });
      return { status, to: phone.socket.sent.map((line: string) => line.split(' ')[0]) };
    },
    check: async (...numbers: string[]) => (await phone.post('/chat/whatsappNumbers', { numbers })).body as any[],
    rows: async () =>
      Object.fromEntries(
        (await app.db.isOnWhatsapp.findMany({ where: { instanceId: phone.id } })).map((row: any) => [
          row.jid,
          row.remoteJid,
        ]),
      ),
    age: (jid: string, days: number) =>
      app.db.isOnWhatsapp.updateMany({
        where: { instanceId: phone.id, jid },
        data: { updatedAt: new Date(Date.now() - days * DAY) },
      }),
    updatedAt: async (jid: string) =>
      (await app.db.isOnWhatsapp.findUnique({ where: { instanceId_jid: { instanceId: phone.id, jid } } }))?.updatedAt,
  };
};

describe('each instance remembers its own numbers', () => {
  it('sends to the address its own WhatsApp gave, whatever another instance has checked', async () => {
    const number = '5511990000011';
    const delivered = pn('551190000011');
    const first = await start('own-first', { [pn(number)]: delivered });
    const second = await start('own-second');

    expect(await first.send(number)).toEqual({ status: 201, to: [delivered] });
    expect(await second.send(number)).toEqual({ status: 201, to: [pn(number)] });
    expect(await first.send(number)).toEqual({ status: 201, to: [delivered] });
    expect(second.asked()).toEqual([pn(number)]);
  });

  it('reads nothing when the instance is not known', async () => {
    const { getOnWhatsappCache } = await import('@utils/onWhatsappCache');
    const phone = await start('unknown');
    await phone.send(pn('34600000012'));
    expect((await getOnWhatsappCache(phone.id, [pn('34600000012')])).size).toBe(1);
    expect((await getOnWhatsappCache(undefined, [pn('34600000012')])).size).toBe(0);
  });

  it('does not use the contacts of another instance', async () => {
    const first = await start('contacts-first');
    const second = await start('contacts-second');
    await first.emit(upsert(incoming(lid('900001'), 'hola', { key: { remoteJidAlt: pn('34600000021') } })));

    expect(await first.send(lid('900001'))).toEqual({ status: 201, to: [pn('34600000021')] });
    expect(await second.send(lid('900001'))).toEqual({ status: 201, to: [lid('900001')] });
    expect(await second.rows()).toEqual({});
  });

  it('forgets them with the instance', async () => {
    const phone = await start('deleted');
    await phone.send(pn('34600000022'));
    expect(await phone.rows()).toEqual({ [pn('34600000022')]: pn('34600000022') });
    await app.db.instance.delete({ where: { id: phone.id } });
    expect(await phone.rows()).toEqual({});
  });
});

describe('only what WhatsApp confirmed is remembered', () => {
  it('remembers the number that was asked and the address in the answer, and nothing else', async () => {
    const written = pn('5511900000031');
    const phone = await start('confirmed', { [written]: pn('551100000031') });
    const found = await phone.check(written, lid('900031'), '120363000000000031@g.us', '1203@newsletter', '34600000404');

    expect(Object.fromEntries(found.map(({ jid, exists }) => [jid, exists]))).toEqual({
      '1203@newsletter': true,
      '120363000000000031@g.us': true,
      [pn('551100000031')]: true,
      [lid('900031')]: true,
      [pn('34600000404')]: false,
    });
    expect(await phone.rows()).toEqual({ [written]: pn('551100000031'), [pn('551100000031')]: pn('551100000031') });
  });

  it.each(['abc@lid', '34600000041 y 34600000042@s.whatsapp.net'])(
    'answers that %s does not exist, without asking or sending',
    async (number) => {
      const phone = await start('malformed');
      expect(await phone.check(number)).toEqual([{ jid: number, exists: false, number }]);
      expect(await phone.send(number)).toEqual({ status: 400, to: [] });
      expect(phone.asked()).toEqual([]);
      expect(await phone.rows()).toEqual({});
    },
  );
});

describe('a message of our own confirms nothing', () => {
  const own = (jid: string, remoteJidAlt?: string) =>
    upsert(incoming(jid, 'hola', { key: { fromMe: true, remoteJidAlt } }));

  it('does not change the address WhatsApp gave', async () => {
    const [written, account] = [pn('5511990000033'), pn('551190000033')];
    const phone = await start('own-writing', { [written]: account });
    expect(await phone.send(written)).toEqual({ status: 201, to: [account] });
    await phone.emit(own(written));

    expect(await phone.send(written)).toEqual({ status: 201, to: [account] });
    expect(phone.asked()).toEqual([written]);
  });

  it('does not make a number without an account exist', async () => {
    const phone = await start('own-message');
    await phone.emit(own(pn('34600000404')));
    await phone.emit(own(lid('900034'), pn('1000')));

    expect(await phone.send('34600000404')).toEqual({ status: 400, to: [] });
    expect(await phone.rows()).toEqual({});
  });
});

describe('two people are never taken for one', () => {
  it('keeps two contacts with similar addresses apart', async () => {
    const [long, short] = [pn('551190000051'), pn('5491100000051')];
    const phone = await start('suffix');
    await phone.emit(upsert(incoming(lid('71900051'), 'hola', { key: { remoteJidAlt: long } })));
    await phone.emit(upsert(incoming(lid('900051'), 'hola', { key: { remoteJidAlt: short } })));

    for (const address of [long, lid('71900051')]) expect(await phone.send(address)).toEqual({ status: 201, to: [long] });
    for (const address of [short, lid('900051')]) expect(await phone.send(address)).toEqual({ status: 201, to: [short] });
  });

  it('keeps a Brazilian landline apart from the mobile with the same last digits', async () => {
    const [landline, mobile] = [pn('551130000052'), pn('5511930000052')];
    const phone = await start('landline');
    await phone.emit(upsert(incoming(landline)));

    expect(await phone.send(mobile)).toEqual({ status: 201, to: [mobile] });
    expect(await phone.send(landline)).toEqual({ status: 201, to: [landline] });
    expect(phone.asked()).toEqual([mobile]);
  });

  it('does not change a number that WhatsApp confirmed for another writing of it', async () => {
    const [confirmed, other] = [pn('525500000054'), pn('5215500000054')];
    const phone = await start('writings');
    expect(await phone.send(confirmed)).toEqual({ status: 201, to: [confirmed] });
    await phone.emit(upsert(incoming(other)));

    for (const jid of [confirmed, other]) expect(await phone.send(jid)).toEqual({ status: 201, to: [jid] });
    expect(phone.asked()).toEqual([confirmed]);
  });

  it.each([['551130000053'], ['5511930000053']])('mixes no answers when only %s has an account', async (account) => {
    const pair = ['551130000053', '5511930000053'];
    const phone = await start('together');
    phone.socket.onWhatsApp = vi.fn(async (...jids: string[]) =>
      jids.filter((jid) => jid === pn(account)).map((jid) => ({ jid, exists: true })),
    );
    const found = await phone.check(...pair);
    expect(found.map(({ jid, exists }) => [jid, exists])).toEqual(pair.map((n) => [pn(n), n === account]));
    expect(await phone.rows()).toEqual({ [pn(account)]: pn(account) });
  });
});

describe('a number already checked is not asked again', () => {
  // [the address of the contact, other ways to write the same number]
  it.each([
    ['Brazil, without the ninth digit', '551190000061', ['551190000061', '5511990000061', '+55 (11) 99000-0061']],
    ['Brazil, with it', '5511990000062', ['551190000062', '5511990000062']],
    ['Mexico', '5215500000063', ['525500000063', '5215500000063']],
    ['Argentina', '5491100000064', ['541100000064', '5491100000064']],
    ['Spain', '34600000065', ['34600000065', '+34 600 000 065']],
  ])('%s', async (_country, contact, writings) => {
    const phone = await start('received');
    await phone.emit(upsert(incoming(pn(contact))));
    for (const number of writings) expect(await phone.send(number)).toEqual({ status: 201, to: [pn(contact)] });
    expect(phone.asked()).toEqual([]);
  });

  it.each([
    ['Argentina', '541100000066', '5491100000066'],
    ['Mexico', '525500000066', '5215500000066'],
  ])('asks once for a number nobody has written from: %s', async (_country, written, account) => {
    const phone = await start('once', { [pn(written)]: pn(account) });
    for (const number of [written, account, written]) {
      expect(await phone.send(number)).toEqual({ status: 201, to: [pn(account)] });
    }
    expect(phone.asked()).toEqual([pn(written)]);
  });

  it('sends two messages at the same time to a new number', async () => {
    const jid = pn('34600000069');
    const phone = await start('at-once');
    // Both wait for the answer of WhatsApp, so both save the number at the same time.
    let answer: () => void;
    const both = new Promise<void>((resolve) => (answer = resolve));
    phone.socket.onWhatsApp = vi.fn(async () => {
      if (phone.asked().length === 2) answer();
      await both;
      return [{ jid, exists: true }];
    });
    const { Logger } = await import('@config/logger.config');
    const errors = vi.spyOn(Logger.prototype, 'error');
    try {
      const text = { number: jid, text: 'hola', linkPreview: false };
      const sends = await Promise.all([1, 2].map(() => phone.post('/message/sendText', text)));
      expect(sends.map(({ status }) => status)).toEqual([201, 201]);
      expect(errors.mock.calls.flat(2)).not.toContain('Saving checked numbers failed');
    } finally {
      errors.mockRestore();
    }
    expect(phone.socket.sent).toEqual([`${jid} text`, `${jid} text`]);
    expect(await phone.rows()).toEqual({ [jid]: jid });
  });

  it('keeps the answer of WhatsApp when the address book is saved at the same time', async () => {
    const [written, account] = [pn('5511990000070'), pn('551190000070')];
    const phone = await start('race', { [written]: account });
    const table = app.db.isOnWhatsapp;
    // The address book is saved between the read and the insert of the answer.
    const createMany = vi.fn(async (args: any) => {
      await table.create({ data: { instanceId: phone.id, jid: written, remoteJid: written } });
      return table.createMany(args);
    });
    app.refs.prisma = {
      isOnWhatsapp: {
        createMany,
        findMany: (args: any) => table.findMany(args),
        updateMany: (args: any) => table.updateMany(args),
        deleteMany: (args: any) => table.deleteMany(args),
      },
    };
    try {
      await phone.send(written);
    } finally {
      app.refs.prisma = app.db;
    }
    expect(createMany).toHaveBeenCalledOnce();
    expect(await phone.rows()).toEqual({ [written]: account, [account]: account });
  });

  it('learns every contact of two syncs at the same time', async () => {
    const phone = await start('sync');
    phone.service.profilePicture = async () => ({ profilePictureUrl: null });
    const person = (index: number) => ({ id: pn(String(34610000000 + index)), name: 'c', lid: lid(`91${index}`) });
    const people = Array.from({ length: 1200 }, (_, index) => person(index));
    const sync = (list: typeof people) => phone.service.contactHandle['contacts.upsert'](list);
    // Each one has contacts of its own and others that both bring, in opposite order.
    await Promise.all([sync(people.slice(0, 1000)), sync(people.slice(200).reverse())]);

    expect(Object.keys(await phone.rows()).sort()).toEqual(people.map(({ id }) => id).sort());
    for (const { id } of [people[0], people[1199]]) expect(await phone.send(id)).toEqual({ status: 201, to: [id] });
    expect(phone.asked()).toEqual([]);
  });

  it('learns the participants of a group', async () => {
    const phone = await start('group');
    const member = pn('34600000067');
    phone.socket.groupMetadata.mockResolvedValueOnce({ participants: [{ id: member }] });
    await phone.service.findParticipants({ groupJid: '120363000000000067@g.us' });

    expect(await phone.rows()).toEqual({ [member]: member });
    expect(await phone.send(member)).toEqual({ status: 201, to: [member] });
    expect(phone.asked()).toEqual([]);
  });
});

describe('the address book of the phone', () => {
  const upsertContacts = async (phone: any, contacts: any[]) => {
    phone.service.profilePicture = async () => ({ profilePictureUrl: null });
    await phone.service.contactHandle['contacts.upsert'](contacts);
  };

  it('does not make a contact without WhatsApp exist', async () => {
    const phone = await start('book');
    await upsertContacts(phone, [{ id: pn('34600000404'), name: 'Sin cuenta' }]);
    expect(await phone.send('34600000404')).toEqual({ status: 400, to: [] });
  });

  it('learns from the history sync who has an account', async () => {
    const [byLid, byName, unknown] = [pn('34600000074'), pn('34600000075'), pn('34600000076')];
    const phone = await start('history');
    phone.service.profilePicture = async () => ({ profilePictureUrl: null });
    const contacts = [
      { id: byLid, name: 'c', lid: lid('900074') },
      { id: byName, notify: 'c' },
      { id: unknown, name: 'c' },
    ];
    await phone.emit({ 'messaging-history.set': { messages: [], chats: [], contacts, isLatest: true, progress: 100 } });

    await vi.waitFor(async () => expect(await phone.rows()).toEqual({ [byLid]: byLid, [byName]: byName }));
  });

  it('does not replace an answer of WhatsApp', async () => {
    const [written, delivered] = [pn('5511990000081'), pn('551190000081')];
    const phone = await start('book-order', { [written]: delivered });
    await phone.send(written);
    await upsertContacts(phone, [{ id: written, name: 'Ana', lid: lid('900081') }]);
    expect(await phone.send(written)).toEqual({ status: 201, to: [delivered] });
  });
});

describe('with Chatwoot on', () => {
  const [contact, other, own] = [pn('34600000077'), pn('34600000078'), ME.id.replace(':1@', '@')];
  const address = lid('900077');

  // What Chatwoot takes as the phone number of that LID: the one of its own contact, or the second address of a message
  // written from the phone.
  it.each([
    ['its own contact', {}],
    ['a message of our own', { fromMe: true, remoteJidAlt: own }],
  ])('remembers the address WhatsApp gave, not the one of %s', async (_source, key) => {
    const chatwoot = createServer((_req, res) => {
      const found = { id: 1, identifier: address, phone_number: `+${other.split('@')[0]}` };
      res.setHeader('content-type', 'application/json').end(JSON.stringify({ payload: [found] }));
    });
    await new Promise<void>((resolve) => chatwoot.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${(chatwoot.address() as AddressInfo).port}`;
      const settings = { enabled: true, accountId: '1', token: 'test', url, nameInbox: 'inbox' };
      const phone = await start('chatwoot', {}, { Chatwoot: { create: settings } });
      await vi.waitFor(() => expect(phone.service.localChatwoot.enabled).toBe(true));

      await phone.emit(upsert(incoming(address, 'hola', { key })));
      await phone.emit(upsert(incoming(address, 'hola', { key: { remoteJidAlt: contact } })));

      expect(await phone.rows()).toMatchObject({ [contact]: contact, [address]: contact });
      for (const jid of [contact, address]) expect(await phone.send(jid)).toEqual({ status: 201, to: [contact] });
    } finally {
      chatwoot.close();
    }
  });
});

describe('this memory never stops a message', () => {
  const contact = pn('34600000091');

  it('sends, receives and stores while its table cannot be used', async () => {
    const phone = await start('broken');
    const table = postgresTable('IsOnWhatsapp').sql;
    const away = table.replace('IsOnWhatsapp', 'IsOnWhatsapp_away');
    await app.db.$executeRawUnsafe(`ALTER TABLE ${table} RENAME TO "IsOnWhatsapp_away"`);
    try {
      expect(await phone.send(contact)).toEqual({ status: 201, to: [contact] });
      const message = incoming(contact);
      await phone.emit(upsert(message));
      expect(await phone.message(message.key.id)).toBeTruthy();
    } finally {
      await app.db.$executeRawUnsafe(`ALTER TABLE ${away} RENAME TO "IsOnWhatsapp"`);
    }
  });

  it('writes nothing while it is off', async () => {
    const { configService } = await import('@config/env.config');
    const data = configService.get<any>('DATABASE').SAVE_DATA;
    data.IS_ON_WHATSAPP = false;
    try {
      const phone = await start('off');
      for (let times = 0; times < 2; times++) expect(await phone.send(contact)).toEqual({ status: 201, to: [contact] });
      await phone.emit(upsert(incoming(contact)));
      expect(phone.asked()).toEqual([contact, contact]);
      expect(await phone.rows()).toEqual({});
    } finally {
      data.IS_ON_WHATSAPP = true;
    }
  });

  it.each([
    [NaN, 1],
    [0, 2],
  ])('sends with %d days configured', async (days, questions) => {
    const data = app.config.get<any>('DATABASE').SAVE_DATA;
    const { configService } = await import('@config/env.config');
    const shared = configService.get<any>('DATABASE').SAVE_DATA;
    const before = data.IS_ON_WHATSAPP_DAYS;
    data.IS_ON_WHATSAPP_DAYS = shared.IS_ON_WHATSAPP_DAYS = days;
    try {
      const phone = await start('days');
      for (let times = 0; times < 2; times++) {
        expect(await phone.send(contact)).toEqual({ status: 201, to: [contact] });
      }
      expect(phone.asked()).toHaveLength(questions);
    } finally {
      data.IS_ON_WHATSAPP_DAYS = shared.IS_ON_WHATSAPP_DAYS = before;
    }
  });
});

describe('how long a number is remembered', () => {
  const contact = pn('34600000071');

  it('is renewed by the messages of the contact, and not on each one', async () => {
    const phone = await start('renewed');
    await phone.emit(upsert(incoming(contact)));

    await phone.age(contact, 1);
    const recent = await phone.updatedAt(contact);
    await phone.emit(upsert(incoming(contact)));
    expect(await phone.updatedAt(contact)).toEqual(recent);

    await phone.age(contact, 6);
    await phone.emit(upsert(incoming(contact)));
    expect(Date.now() - (await phone.updatedAt(contact)).getTime()).toBeLessThan(DAY);
  });

  it('is asked again once when the time is over', async () => {
    const phone = await start('expired');
    await phone.send(contact);
    await phone.age(contact, 8);
    for (let times = 0; times < 3; times++) await phone.send(contact);
    expect(phone.asked()).toEqual([contact, contact]);
  });

  it('is deleted afterwards, also for instances that no longer connect', async () => {
    const idle = await start('idle');
    await idle.send(contact);
    await idle.age(contact, 8);

    vi.useFakeTimers({ now: Date.now() + 2 * 60 * 60 * 1000, toFake: ['Date'] });
    try {
      const phone = await start('cleanup');
      await phone.send(pn('34600000072'));
      expect(await phone.rows()).toEqual({ [pn('34600000072')]: pn('34600000072') });
    } finally {
      vi.useRealTimers();
    }
    expect(await idle.rows()).toEqual({});
  });

  it('finds a number and the expired ones through an index', async () => {
    const plan = async (query: string) =>
      app.db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
        return JSON.stringify(await tx.$queryRawUnsafe(`EXPLAIN ${query}`));
      });
    const table = postgresTable('IsOnWhatsapp').sql;
    expect(await plan(`SELECT * FROM ${table} WHERE "instanceId" = 'i' AND "jid" IN ('a', 'b')`)).toMatch(
      /IsOnWhatsapp_pkey/,
    );
    expect(await plan(`DELETE FROM ${table} WHERE "updatedAt" < now()`)).toMatch(/IsOnWhatsapp_updatedAt_idx/);
  });
});
