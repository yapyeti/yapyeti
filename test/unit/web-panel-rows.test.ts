import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { ANA, ANA_HIDDEN, BEA, GROUP, ME } from '../support/simulated-yapyeti.mts';

const from = (name: string) => import(join(process.cwd(), 'tools/web-panel', name));
let messageRow: (record: unknown) => any;
let chatRow: (record: unknown) => any;
let People: any;
let Sends: any;
let fileIn: (answer: AsyncIterable<Uint8Array>, maxBytes: number) => Promise<Buffer | undefined>;
beforeAll(async () => {
  ({ messageRow, chatRow } = await from('rows.mjs'));
  ({ People } = await from('people.mjs'));
  ({ Sends } = await from('sends.mjs'));
  ({ fileIn } = await from('files.mjs'));
});

const record = (message: unknown, more = {}) => ({
  id: 'message1',
  key: { id: 'REF1', remoteJid: ANA, fromMe: false },
  message,
  messageTimestamp: 1_700_000_000,
  ...more,
});

describe('what the web panel takes from a stored message', () => {
  it('leaves out what is not a message of a person or a group', () => {
    const key = { id: 'REF1', remoteJid: ANA };
    for (const strange of [
      undefined,
      null,
      'text',
      {},
      record({}, { id: 5 }),
      record({}, { key: undefined }),
      record({}, { key: { ...key, id: {} } }),
      record({}, { key: { ...key, remoteJid: 'status@broadcast' } }),
      record({}, { key: { ...key, remoteJid: '120363000000000001@newsletter' } }),
      record({}, { key: { ...key, remoteJid: `${'1'.repeat(500)}@s.whatsapp.net` } }),
      record({}, { key: { ...key, remoteJid: [ANA] } }),
      record({}, { messageTimestamp: 'yesterday' }),
      record({}, { messageTimestamp: -1 }),
    ])
      expect(messageRow(strange), JSON.stringify(strange)).toBeUndefined();
  });

  it('cannot show buttons, lists nor polls, and says in each language which ones they are and where to look', async () => {
    const kinds = [
      'buttons',
      'buttonsResponse',
      'interactive',
      'list',
      'listResponse',
      'template',
      'pollCreationMessageV3',
    ];
    for (const kind of kinds) {
      const name = kind.includes('Message') ? kind : `${kind}Message`;
      expect(messageRow(record({ [name]: { title: 'Choose' } })).type, name).toBe('unsupported');
    }
    const { TEXTS } = await from('page/texts.js');
    expect(TEXTS.en.message.unsupported).toMatch(/cannot show.*buttons, lists and polls.*on the phone/);
    expect(TEXTS.es.message.unsupported).toMatch(/no puede enseñar.*botones, las listas y las encuestas.*del móvil/);
  });

  it('is not ended by contents without the form that they have to have', () => {
    const deep = JSON.parse('['.repeat(3_000) + ']'.repeat(3_000));
    const kinds = ['image', 'sticker', 'audio', 'video', 'ptv', 'document', 'documentWithCaption', 'location'];
    for (const kind of [...kinds, 'liveLocation', 'contact', 'contactsArray', 'reaction'])
      for (const content of [{}, [], deep, 'text', 7, { message: 5, contacts: 5, key: 5, fileLength: {}, vcard: [] }]) {
        const row = messageRow(record({ [`${kind}Message`]: content }));
        expect(JSON.stringify(row).length, kind).toBeLessThan(500);
      }
    for (const message of [undefined, null, 'text', 5, { conversation: 5 }, { futureMessage: { text: 'x' } }])
      expect(messageRow(record(message)).type).toBe('unsupported');
    const more = { MessageUpdate: 'x', contextInfo: 'x', pushName: {}, status: [] };
    expect(messageRow(record({ conversation: 'hello' }, more))).toMatchObject({ type: 'text', text: 'hello' });
  });

  it('cuts what is longer than WhatsApp lets, and a name is one line that says what it is', () => {
    const row = messageRow(
      record({
        documentMessage: {
          caption: 'x'.repeat(100_000),
          fileName: `photo\u202egpj.exe\r\nX: 1${'y'.repeat(500)}`,
          mimetype: 'text/html"><script>',
          fileLength: { low: -1, high: 0 },
        },
      }),
    );
    expect(row.text).toHaveLength(65_536);
    expect(row.file.name).toMatch(/^photogpj\.exe X: 1y+$/);
    expect(row.file.name.length).toBeLessThanOrEqual(120);
    expect(row.file.type).toBe('text/html');
    expect(row.file.size).toBe(4_294_967_295);
  });

  it('has no name where YapYeti wrote the digits of the address instead of one', () => {
    const nameIn = (more: object, pushName: string) =>
      messageRow(record({ conversation: 'hello' }, { key: { id: 'REF1', ...more }, pushName }));
    const digits = (address: string) => address.split('@')[0];
    expect(nameIn({ remoteJid: ANA_HIDDEN }, digits(ANA_HIDDEN)).name).toBeUndefined();
    expect(nameIn({ remoteJid: ANA_HIDDEN, remoteJidAlt: ANA }, digits(ANA)).name).toBeUndefined();
    expect(nameIn({ remoteJid: ANA }, 'Ana 2').name).toBe('Ana 2');
    const inGroup = { remoteJid: GROUP, participant: ANA_HIDDEN, participantAlt: ANA };
    expect(nameIn(inGroup, digits(ANA_HIDDEN)).author).toEqual({ address: ANA_HIDDEN, number: digits(ANA) });
  });

  it('a chat needs its last message, and a count that is a number', () => {
    const lastMessage = record({ conversation: 'hello' });
    expect(chatRow({ remoteJid: ANA })).toBeUndefined();
    expect(chatRow({ remoteJid: 'status@broadcast', lastMessage })).toBeUndefined();
    expect(chatRow({ remoteJid: ANA, lastMessage, unreadCount: '<b>3</b>' })).toMatchObject({
      address: ANA,
      unread: 0,
    });
  });

  it('knows by the last message that there is something unread, if there is no count', () => {
    const unreadWith = (more: object, unreadCount: unknown = null) =>
      chatRow({ remoteJid: ANA, unreadCount, lastMessage: record({ conversation: 'hello' }, more) }).unread;
    expect(unreadWith({ status: 'DELIVERY_ACK' })).toBeUndefined();
    expect(unreadWith({ status: 'DELIVERY_ACK' }, 0)).toBe(0);
    expect(unreadWith({ status: 'READ' })).toBe(0);
    expect(unreadWith({ status: null })).toBe(0);
    const ours = { status: 'DELIVERY_ACK', key: { id: 'REF1', remoteJid: ANA, fromMe: true } };
    expect(unreadWith(ours)).toBe(0);
  });
});

describe('the file that comes in an answer', () => {
  const file = randomBytes(1_000);
  const answer = { caption: 'not this one: "base64":"AAAA"', size: { fileLength: '5' }, base64: '', mimetype: 'x' };
  async function* inPieces(text: string, size: number) {
    const bytes = Buffer.from(text);
    for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
  }

  it.each([1, 3, 7, 64, 10_000])(
    'is the same in pieces of %i bytes, with one, two or three at the end',
    async (size) => {
      for (const length of [998, 999, 1_000]) {
        const text = JSON.stringify({ ...answer, base64: file.subarray(0, length).toString('base64') });
        expect((await fileIn(inPieces(text, size), 1_000)).equals(file.subarray(0, length))).toBe(true);
      }
    },
  );

  it('has a limit, and is nothing if it is not there or was cut', async () => {
    const text = JSON.stringify({ ...answer, base64: file.toString('base64') });
    await expect(fileIn(inPieces(text, 64), 999)).rejects.toThrow(RangeError);
    await expect(fileIn(inPieces(JSON.stringify({ message: 'x'.repeat(2_000) }), 64), 999)).rejects.toThrow(RangeError);
    expect(await fileIn(inPieces(text.slice(0, 900), 64), 1_000)).toBeUndefined();
    expect(await fileIn(inPieces('{"base64":null}', 64), 1_000)).toBeUndefined();
    expect(await fileIn(inPieces(JSON.stringify(answer), 64), 1_000)).toHaveLength(0);
  });
});

describe('the two addresses of a person', () => {
  const OTHER_HIDDEN = '200000000000002@lid';

  it('are joined by what that person writes, and by nothing else', () => {
    const people = new People();
    people.own = ME;
    for (const [address, other, isMine] of [
      [ANA_HIDDEN, ANA, true], // in what the account writes, the other address can be its own
      [ANA_HIDDEN, ME, false],
      [ANA_HIDDEN, OTHER_HIDDEN, false],
      [ANA, BEA, false],
      [GROUP, ANA, false],
      [ANA, undefined, false],
    ])
      expect(people.learn({ address, other, isMine }), `${address} ${other}`).toBeUndefined();
    expect(people.addressesOf(ANA)).toEqual([ANA]);
    expect(people.learn({ address: ANA_HIDDEN, other: ANA, isMine: false })).toBe('joined');
    expect([people.mainOf(ANA_HIDDEN), people.mainOf(ANA)]).toEqual([ANA, ANA]);
    expect(people.learn({ address: ANA, other: ANA_HIDDEN, isMine: false })).toBeUndefined();
  });

  it.each([
    ['a number that changed hands', ANA, OTHER_HIDDEN],
    ['somebody who changed number', BEA, ANA_HIDDEN],
  ])('are parted for good with a doubt: %s', (_what, phone, hidden) => {
    const people = new People();
    people.join(ANA, ANA_HIDDEN);
    expect(people.join(phone, hidden)).toBe('parted');
    for (const address of [ANA, BEA, ANA_HIDDEN, OTHER_HIDDEN]) expect(people.addressesOf(address)).toEqual([address]);
    // Whichever comes again, nobody knows which one is true.
    expect(people.join(ANA, ANA_HIDDEN)).toBeUndefined();
    expect(people.join(phone, hidden)).toBeUndefined();
    expect(people.addressesOf(ANA)).toEqual([ANA]);
  });

  it('do not fill the memory', () => {
    const people = new People();
    for (let i = 0; i < 30_000; i++)
      people.join(`1555${String(i).padStart(7, '0')}@s.whatsapp.net`, `2${String(i).padStart(14, '0')}@lid`);
    expect(people.addressesOf('15550000000@s.whatsapp.net')).toHaveLength(1);
    expect(people.addressesOf('15550029999@s.whatsapp.net')).toHaveLength(2);
  });
});

describe('the messages that a whole team has waiting', () => {
  it('have a limit, and whoever has none is not told to discard theirs', () => {
    const inbox = {
      status: { yapyeti: 'ok', whatsapp: 'connected', sending: 'ok' },
      addressOf: (id: string) => id,
      idOf: (address: string) => address,
      unreadOf: () => new Promise(() => undefined),
    };
    const sends = new Sends({}, inbox);
    const add = (by: string, i: number) =>
      sends.add({ id: `${by}-${i}-`.padEnd(20, '0'), by, chatId: ANA, text: 'hi' });
    const why = (by: string) => {
      try {
        return add(by, 99).state;
      } catch (error) {
        return `${error.status} ${error.code}`;
      }
    };
    for (let person = 0; person < 10; person++) for (let i = 0; i < 30; i++) add(`person${person}`, i);
    expect(why('person0')).toBe('429 tooManyPending');
    expect(why('another')).toBe('503 busy');
    expect(sends.pending()).toHaveLength(300);
  });
});
