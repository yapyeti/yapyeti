import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ANA,
  ANA_HIDDEN,
  BEA,
  eventually,
  FakeYapYeti,
  GROUP,
  Panel,
  Person,
  startPanel,
  startYapYeti,
} from '../fixtures/web-panel';

const now = () => Math.floor(Date.now() / 1_000);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const idFor = (name: string) => `${name}-`.padEnd(20, '0');

let api: FakeYapYeti;
let panel: Panel;
let ana: Person;
const people: Person[] = [];

async function start(env = {}) {
  panel = await startPanel({ YAPYETI_URL: api.url, ...env });
  ana = await enter('ana');
}
async function enter(user: string) {
  const person = await new Person(panel).signIn(user);
  people.push(person);
  return person;
}
/** Of what YapYeti stores and the panel does not use, so that each message is half a megabyte. */
const long = { conversionData: 'x'.repeat(450_000) };
const send = (person: Person, chat: string, id: string, text: string) =>
  person.get(`chats/${chat}/messages`, { body: { id: idFor(id), text } });

beforeEach(async () => {
  api = await startYapYeti();
});
afterEach(async () => {
  people.splice(0).forEach((person) => person.leave());
  await panel?.stop();
  api.stop();
});

describe('the chats of the panel', () => {
  it('has a person once, with the number and the private address, and what both have', async () => {
    api.add({ conversation: 'from the number' }, { at: now() - 50 });
    api.add({ conversation: 'from the private one' }, { from: ANA_HIDDEN, at: now() - 40, key: { remoteJidAlt: ANA } });
    api.add({ conversation: 'an answer' }, { from: ANA, isMine: true, at: now() - 30 });
    api.add({ conversation: 'I am another one' }, { from: BEA, name: 'Bea', at: now() - 20 });
    api.unread = { [ANA]: 1, [ANA_HIDDEN]: 2 };
    await start();
    await ana.open();

    const { chats, next } = await ana.get('chats');
    expect(next).toBeNull();
    expect(chats.map(({ name, number, unread }: any) => [name, number, unread])).toEqual([
      ['Bea', '15550100002', 0],
      ['Ana', '15550100001', 3],
    ]);
    expect(chats[1].last).toEqual({ type: 'text', text: 'an answer', isMine: true });

    const { messages } = await ana.get(`chats/${chats[1].id}/messages`);
    expect(messages.map(({ text }: any) => text)).toEqual(['an answer', 'from the private one', 'from the number']);
  });

  it('puts two chats in one when it learns that they are the same person, and the old id still works', async () => {
    api.add({ conversation: 'one' }, { from: ANA, at: now() - 50 });
    api.add({ conversation: 'two' }, { from: ANA_HIDDEN, name: 'Ana from the other address', at: now() - 40 });
    await start();
    await ana.open();
    const old = await ana.chat('Ana from the other address');
    const main = await ana.chat('Ana');
    expect(old).not.toBe(main);

    api.add({ conversation: 'three' }, { from: ANA_HIDDEN, key: { remoteJidAlt: ANA } });
    expect(await ana.event('joined')).toEqual({ chatId: main, oldId: old });
    expect(await ana.event('message')).toMatchObject({ chatId: main, message: { text: 'three' } });
    expect((await ana.get('chats')).chats).toHaveLength(1);
    const { chat, messages } = await ana.get(`chats/${old}/messages`);
    expect([chat.id, messages.length]).toEqual([main, 3]);
  });

  it('asks WhatsApp who a number is once, and only for a chat that is opened', async () => {
    api.add({ conversation: 'one' }, { from: ANA });
    api.add({ conversation: 'two' }, { from: ANA_HIDDEN, name: 'Hidden' });
    api.hidden = { '15550100001': ANA_HIDDEN };
    await start();
    await ana.open();
    const chat = await ana.chat('Ana');
    expect(api.asked('fetchLid')).toHaveLength(0);
    await ana.get(`chats/${chat}/messages`);
    expect(await ana.event('joined')).toMatchObject({ chatId: chat });
    await ana.get(`chats/${chat}/messages`);
    expect(api.asked('fetchLid')).toHaveLength(1);
  });

  it('gives them by pages, also the ones of the same second, without losing nor repeating one', async () => {
    const at = now() - 1_000;
    for (let i = 0; i < 130; i++)
      api.add({ conversation: 'hello' }, { from: `1555020${String(i).padStart(4, '0')}`, name: `Person ${i}`, at });
    await start();
    await ana.open();
    const names: string[] = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
      const { chats, next } = await ana.get(`chats${after}`);
      names.push(...chats.map(({ name }: any) => name));
      if (!next) break;
      after = `?after=${next}`;
    }
    expect(names).toHaveLength(130);
    expect(new Set(names).size).toBe(130);
  });

  it('are all there after a reload that came while more were being read', async () => {
    const at = now() - 1_000;
    const more = (i: number) => ({ from: `1555020${String(i).padStart(4, '0')}`, name: `Person ${i}`, at: at - i });
    for (let i = 0; i < 330; i++) api.add({ conversation: 'hello' }, more(i));
    await start();
    await ana.open();
    let release: () => void;
    api.answers.findChats = async (body) => {
      if (body.skip && !release) await new Promise<void>((resolve) => (release = resolve));
      return api.usual('findChats', body);
    };
    const second = ana.get(`chats?after=${(await ana.get('chats')).next}`);
    await eventually(() => expect(release).toBeDefined());
    api.add({ conversation: 'years ago' }, { from: BEA, name: 'Bea', at: 1_600_000_000 });
    await ana.event('reload');
    release();
    expect((await second).status).toBe(200);

    const names: string[] = [];
    for (let next: string | null = ''; next !== null; ) {
      const page = await ana.get(`chats${next && `?after=${next}`}`);
      names.push(...page.chats.map(({ name }: any) => name));
      next = page.next;
    }
    expect(names).toHaveLength(331);
  });

  it('say that the number is hidden, and not the private address where YapYeti has no name', async () => {
    api.add({ conversation: 'hello' }, { from: ANA_HIDDEN, name: ANA_HIDDEN.split('@')[0] });
    await start();
    await ana.open();
    const [{ id, name, number }] = (await ana.get('chats')).chats;
    expect([name, number]).toEqual([undefined, undefined]);
    await ana.get(`chats/${id}/messages`);
    expect(ana.said).not.toContain(ANA_HIDDEN.split('@')[0]);
  });

  it('are all there although their last messages do not fit in an answer, and one that never fits hides only itself', async () => {
    const at = now() - 1_000;
    const names = Array.from({ length: 30 }, (_, i) => `Person ${i}`);
    names.forEach((name, i) =>
      api.add(
        { conversation: 'hello' },
        { from: `1555020${String(i).padStart(4, '0')}`, name, at: at - i, context: long },
      ),
    );
    api.add({ conversation: 'x'.repeat(9_000_000) }, { from: BEA, name: 'Bea', at: at - 10 });
    await start();
    const { status, chats } = await ana.get('chats');
    expect(status).toBe(200);
    expect(chats.map(({ name }: any) => name)).toEqual(names);
  });
});

it('the panel does not give a group the name of whoever writes in it, which would look like a chat with them', async () => {
  const inGroup = { from: GROUP, name: 'Bea', key: { participant: BEA } };
  await start();
  await ana.open();
  api.add({ conversation: 'hello, everybody' }, inGroup);
  const { id, isGroup, name } = await ana.event('chat');
  expect([isGroup, name]).toEqual([true, undefined]);
  expect((await ana.get('chats')).chats[0].name).toBeUndefined();

  api.groups = { [GROUP]: 'Reading club' };
  api.add({ conversation: 'and goodbye' }, inGroup);
  await ana.event('chat', (chat) => chat.id === id && chat.name === 'Reading club');
  for (const chat of ana.of('chat')) expect(chat.name).not.toBe('Bea');
});

describe('the new messages of the panel', () => {
  it('reach every page with one question for all of them, and nothing is asked without pages', async () => {
    api.add({ conversation: 'hello' });
    await start({ POLL_SECONDS: '0.2' });
    const leo = await enter('leo');
    const newest = () => api.asked('findMessages').filter(({ body }) => !body.where.key).length;
    await sleep(500);
    expect(newest()).toBe(0);

    const pages = await Promise.all(
      [ana, ana, leo, leo, leo]
        .map((person) => new Person(panel))
        .map(async (page, at) => {
          page.cookie = at < 2 ? ana.cookie : leo.cookie;
          people.push(page);
          return page.open();
        }),
    );
    const before = newest();
    await sleep(2_000);
    const asked = newest() - before;
    expect(asked).toBeGreaterThan(3);
    // Each one apart would be fifty.
    expect(asked).toBeLessThanOrEqual(11);

    api.add({ conversation: 'is anybody there?' });
    for (const page of pages)
      expect((await page.event('message')).message).toMatchObject({ text: 'is anybody there?', isMine: false });

    pages.forEach((page) => page.leave());
    await sleep(600);
    const after = newest();
    await sleep(600);
    expect(newest()).toBe(after);
  });

  it('tells how the ones of the account go, and when one is edited or deleted', async () => {
    const mine = api.add({ conversation: 'see you' }, { isMine: true });
    const theirs = api.add({ conversation: 'I should not have said this' });
    await start();
    await ana.open();
    mine.MessageUpdate = [{ status: 'READ' }, { status: 'DELIVERY_ACK' }];
    expect((await ana.event('message', ({ message }) => message.isMine)).message.state).toBe('read');
    theirs.MessageUpdate = [{ status: 'DELETED' }];
    const { message } = await ana.event('message', (data) => !data.message.isMine);
    expect(message).toMatchObject({ id: theirs.id, type: 'deleted' });
    expect(JSON.stringify(message)).not.toContain('should not');
  });

  it('asks to load again when old ones arrive, which are not the newest', async () => {
    for (let i = 0; i < 70; i++) api.add({ conversation: 'today' });
    await start();
    await ana.open();
    expect((await ana.get('chats')).chats).toHaveLength(1);
    api.add({ conversation: 'years ago' }, { from: BEA, name: 'Bea', at: 1_600_000_000 });
    await ana.event('reload');
    await eventually(async () => expect((await ana.get('chats')).chats).toHaveLength(2));
  });

  it('does not ask to load again for what is not a chat, nor for one that YapYeti had not counted yet', async () => {
    api.add({ conversation: 'hello' });
    await start();
    await ana.open();
    for (let i = 0; i < 3; i++) api.add({ conversation: `status ${i}` }, { from: 'status@broadcast' });
    api.add({ conversation: 'after the statuses' });
    await ana.event('message', ({ message }) => message.text === 'after the statuses');

    let isLate = true;
    api.answers.findMessages = (body) => {
      const answer: any = api.usual('findMessages', body);
      if (isLate && api.messages.length === 6) {
        isLate = false;
        answer.body.messages.total--;
      }
      return answer;
    };
    api.add({ conversation: 'between both' });
    await ana.event('message', ({ message }) => message.text === 'between both');
    const asked = api.asked('findMessages').length;
    await eventually(() => expect(api.asked('findMessages').length).toBeGreaterThan(asked + 3));
    expect(isLate).toBe(false);
    expect(ana.of('reload')).toHaveLength(0);
  });

  it('comes back by itself when YapYeti does, and says it meanwhile', async () => {
    api.add({ conversation: 'before' });
    await start();
    await ana.open();
    const down = () => ({ status: 502, body: {} });
    api.answers = { connectionState: down, findMessages: down };
    await ana.event('status', ({ yapyeti }) => yapyeti === 'unreachable');
    expect(await ana.get(`chats/${await ana.chat()}/messages`)).toMatchObject({ status: 503, error: 'unreachable' });
    api.add({ conversation: 'while it was down' });
    api.answers = {};
    expect((await ana.event('message')).message.text).toBe('while it was down');
    expect(ana.of('status').at(-1)).toMatchObject({ yapyeti: 'ok', whatsapp: 'connected' });
  });
});

describe('a conversation of the panel', () => {
  it('goes back to the first message, of the two addresses, although many are of the same second', async () => {
    const at = now() - 5_000;
    const expected: string[] = [];
    for (let i = 0; i < 300; i++) {
      // In the middle, more than a page of the same second.
      const when = at + (i < 100 ? i : i < 200 ? 100 : i);
      const isHidden = i % 3 === 0;
      const text = `message ${i}`;
      api.add(
        { conversation: text },
        { from: isHidden ? ANA_HIDDEN : ANA, at: when, key: isHidden ? { remoteJidAlt: ANA } : {} },
      );
      expected.push(text);
    }
    await start();
    await ana.open();
    const chat = await ana.chat();
    const found = new Map<string, any>();
    let before = '';
    for (let page = 0; page < 20; page++) {
      const { messages, next } = await ana.get(`chats/${chat}/messages${before}`);
      // What a page has not is older than all that it has: nothing is left in the middle.
      for (const message of messages) found.set(message.id, message);
      if (!next) break;
      before = `?before=${next}`;
      const oldest = Math.min(...[...found.values()].map((one) => one.at));
      const between = api.messages.filter((one) => one.messageTimestamp * 1_000 > oldest);
      expect(between.every((one) => found.has(one.id))).toBe(true);
    }
    expect([...found.values()].map(({ text }) => text).sort()).toEqual(expected.sort());
  });

  it('is whole although its messages do not fit in an answer, and one that never fits does not hide the others', async () => {
    const at = now() - 100;
    for (let i = 0; i < 30; i++) api.add({ conversation: `${i} ${'x'.repeat(60_000)}` }, { at: at + i, context: long });
    api.add({ conversation: `too long ${'x'.repeat(9_000_000)}` }, { at: at + 15 });
    await start();
    const chat = await ana.chat();
    const found = new Set<number>();
    for (let next: string | null = ''; next !== null; ) {
      const page = await ana.get(`chats/${chat}/messages${next && `?before=${next}`}`);
      expect(page.status).toBe(200);
      // An answer waits in the memory until it is read, so it has a size too.
      expect(JSON.stringify(page).length).toBeLessThan(1_200_000);
      for (const { text } of page.messages) found.add(parseInt(text));
      next = page.next;
    }
    expect([...found]).toEqual(Array.from({ length: 30 }, (_, i) => 29 - i));
  });

  it('is read when somebody says so, or answers, and not when it is opened', async () => {
    api.add({ conversation: 'one' });
    const last = api.add({ conversation: 'two' });
    api.unread = { [ANA]: 2 };
    await start();
    await ana.open();
    const chat = await ana.chat();
    expect((await ana.get(`chats/${chat}/messages`)).chat.unread).toBe(2);
    expect(api.asked('markMessageAsRead')).toHaveLength(0);

    expect((await ana.get(`chats/${chat}/read`, { method: 'POST' })).status).toBe(200);
    const [{ body }] = api.asked('markMessageAsRead');
    expect(body.readMessages).toHaveLength(2);
    expect(body.readMessages[0]).toEqual({ remoteJid: ANA, id: last.key.id, fromMe: false });
    expect(await ana.event('chat', ({ unread }) => unread === 0)).toMatchObject({ id: chat });
    await ana.get(`chats/${chat}/read`, { method: 'POST' });
    expect(api.asked('markMessageAsRead')).toHaveLength(1);
  });

  it('a chat that comes without a count stays unread until somebody reads it', async () => {
    api.unread = { [ANA]: null };
    const writes = (text: string) => api.add({ conversation: text }, { status: 'DELIVERY_ACK' });
    await start();
    await ana.open();
    writes('one');
    writes('two');
    await ana.event('chat', ({ unread }) => unread === 2);
    const unreadNow = async () => (await ana.get('chats')).chats[0].unread;
    // The panel asks for the chats again after a change.
    const again = async () => {
      const before = api.asked('findChats').length;
      await eventually(() => expect(api.asked('findChats').length).toBeGreaterThan(before), 10_000);
      await sleep(100);
    };
    await again();
    expect(await unreadNow()).toBe(2);
    // Who starts later only knows that there is something.
    await panel.stop();
    await start();
    expect(await unreadNow()).toBe(1);

    await ana.open();
    await ana.get(`chats/${await ana.chat()}/read`, { method: 'POST' });
    expect(api.asked('markMessageAsRead')).toHaveLength(1);
    await again();
    expect(await unreadNow()).toBe(0);
  }, 30_000);

  it('a message that is in the list of chats before the panel sees it as new is counted once', async () => {
    await start();
    await ana.open();
    // The chats are asked for while the question for the new messages still has the answer of before.
    const before = api.usual('findMessages', { where: {}, page: 1, offset: 100 });
    api.answers.findMessages = () => before;
    api.unread = { [ANA]: null, [BEA]: 1 };
    api.add({ conversation: 'one' }, { status: 'DELIVERY_ACK' });
    api.add({ conversation: 'two' }, { status: 'DELIVERY_ACK' });
    api.add({ conversation: 'from another one' }, { from: BEA, name: 'Bea' });
    const unread = async () =>
      Object.fromEntries((await ana.get('chats')).chats.map(({ name, unread }: any) => [name, unread]));
    // Without a count, it only knows that there is something.
    expect(await unread()).toEqual({ Ana: 1, Bea: 1 });

    api.answers = {};
    await ana.event('message', ({ message }) => message.text === 'two');
    expect(await unread()).toEqual({ Ana: 2, Bea: 1 });

    // And of the ones that it had counted, none is lost.
    const then = api.usual('findMessages', { where: {}, page: 1, offset: 100 });
    api.answers.findMessages = () => then;
    api.add({ conversation: 'three' }, { status: 'DELIVERY_ACK' });
    await ana.event('chat', ({ last }) => last.text === 'three');
    expect(await unread()).toEqual({ Ana: 2, Bea: 1 });
    api.answers = {};
    await ana.event('message', ({ message }) => message.text === 'three');
    expect(await unread()).toEqual({ Ana: 3, Bea: 1 });
  }, 30_000);

  it('two messages in a row of a new chat, which YapYeti has counted before the panel sees them as new, are two', async () => {
    await start();
    await ana.open();
    const before = api.usual('findMessages', { where: {}, page: 1, offset: 100 });
    api.answers.findMessages = () => before;
    api.unread = { [ANA]: 2 };
    api.add({ conversation: 'one' });
    api.add({ conversation: 'two' });
    const unread = async () => (await ana.get('chats')).chats[0].unread;
    expect(await unread()).toBe(2);

    api.answers = {};
    await ana.event('message', ({ message }) => message.text === 'two');
    expect(await unread()).toBe(2);
    expect(ana.of('chat').map((chat) => chat.unread)).not.toContain(3);

    // One that comes after what YapYeti counted is one more.
    api.answers.findChats = () => ({ status: 503 });
    api.add({ conversation: 'three' });
    await ana.event('message', ({ message }) => message.text === 'three');
    expect(await unread()).toBe(3);
  }, 30_000);

  it('says who writes in a group, and marks as read with that person', async () => {
    api.add(
      { conversation: 'hello, everybody' },
      { from: GROUP, key: { participant: ANA_HIDDEN, participantAlt: ANA } },
    );
    api.unread = { [GROUP]: 1 };
    await start();
    await ana.open();
    const [chat] = (await ana.get('chats')).chats;
    expect(chat).toMatchObject({ isGroup: true, unread: 1 });
    expect(chat.number).toBeUndefined();
    const { messages } = await ana.get(`chats/${chat.id}/messages`);
    expect(messages[0].author).toEqual({ name: 'Ana', number: '15550100001' });
    await ana.get(`chats/${chat.id}/read`, { method: 'POST' });
    expect(api.asked('markMessageAsRead')[0].body.readMessages[0].participant).toBe(ANA_HIDDEN);
  });
});

describe('sending from the panel', () => {
  let chat: string;
  beforeEach(async () => {
    api.add({ conversation: 'hello' }, { at: now() - 10 });
    api.unread = { [ANA]: 1 };
    await start();
    await ana.open();
    chat = await ana.chat();
  });

  it('answers at once, says to everybody how it ended, and marks the chat as read after', async () => {
    const leo = await enter('leo');
    await leo.open();
    let answer: () => void;
    api.answers.sendText = async (body) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return api.usual('sendText', body);
    };
    const taken = await send(ana, chat, 'first', ' hi <b>Ana</b> ');
    expect(taken).toMatchObject({ status: 202, state: 'sending', by: 'ana', chatId: chat, text: ' hi <b>Ana</b> ' });
    await eventually(() => expect(api.asked('sendText')).toHaveLength(1));
    // The text as it was written, without a visit to the addresses that it has.
    expect(api.asked('sendText')[0].body).toEqual({ number: ANA, text: ' hi <b>Ana</b> ', linkPreview: false });
    expect(api.asked('markMessageAsRead')).toHaveLength(0);
    expect((await leo.get(`chats/${chat}/messages`)).sends).toMatchObject([{ id: idFor('first'), state: 'sending' }]);

    answer();
    const { ref } = await leo.event('send', ({ state }) => state === 'sent');
    expect((await leo.event('message', ({ message }) => message.ref === ref)).message).toMatchObject({ isMine: true });
    await eventually(() => expect(api.asked('markMessageAsRead')).toHaveLength(1));
    expect(api.asked('markMessageAsRead')[0].body.readMessages).toMatchObject([{ remoteJid: ANA, fromMe: false }]);
  });

  it('with one that does not go out, the person does not see that it was read, and the next ones do not go either', async () => {
    api.add({ conversation: 'hello' }, { from: BEA, name: 'Bea' });
    const bea = (await ana.event('chat', ({ name }) => name === 'Bea')).id;
    let refuse: () => void;
    api.answers.sendText = async (body) => {
      if (body.number !== ANA) return api.usual('sendText', body);
      await new Promise<void>((resolve) => (refuse = resolve));
      return { status: 429, body: { response: { message: ['Limite de mensagens em 24 horas'] } } };
    };
    await send(ana, chat, 'one', 'The price is');
    await send(ana, chat, 'two', '50');
    await send(ana, bea, 'three', 'for another one');
    await ana.event('send', ({ text, state }) => text === 'for another one' && state === 'sent');
    refuse();
    await ana.event('send', ({ error }) => error === 'previousNotSent');
    const { sends } = await ana.get('sends');
    expect(sends.map(({ chatId, text, state, error }: any) => [chatId, text, state, error])).toEqual([
      [chat, 'The price is', 'notSent', 'dayLimit'],
      [chat, '50', 'notSent', 'previousNotSent'],
    ]);
    expect(api.asked('sendText').map(({ body }) => body.text)).toEqual(['The price is', 'for another one']);
    expect(api.unread[ANA]).toBe(1);
    expect((await ana.get('chats')).chats.find(({ id }: any) => id === chat).unread).toBe(1);
  });

  it('one person does not take the place of the others, however much they send', async () => {
    const leo = await enter('leo');
    const chats: string[] = [];
    for (let i = 0; i < 9; i++) {
      api.add({ conversation: 'hello' }, { from: `1555020000${i}`, name: `Person ${i}` });
      chats.push((await ana.event('chat', ({ name }) => name === `Person ${i}`)).id);
    }
    let release: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    api.answers.sendText = async (body) => {
      if (body.text !== 'mine') await hold;
      return api.usual('sendText', body);
    };
    for (const [i, one] of chats.slice(0, 8).entries()) await send(ana, one, `many${i}`, 'one of many');
    await send(leo, chats[8], 'mine', 'mine');
    await ana.event('send', ({ by, state }) => by === 'leo' && state === 'sent');
    release();
    await eventually(() => expect(ana.of('send').filter(({ state }) => state === 'sent')).toHaveLength(9));
  });

  it('keeps the order when two chats are found to be the same person', async () => {
    api.add({ conversation: 'hello' }, { from: ANA_HIDDEN, name: 'Ana hidden' });
    const other = (await ana.event('chat', ({ name }) => name === 'Ana hidden')).id;
    let release: () => void;
    api.answers.sendText = async (body) => {
      if (body.text === 'one') await new Promise<void>((resolve) => (release = resolve));
      return api.usual('sendText', body);
    };
    await send(ana, other, 'one', 'one');
    await send(ana, other, 'two', 'two');
    api.add({ conversation: 'it is me' }, { from: ANA_HIDDEN, key: { remoteJidAlt: ANA } });
    await ana.event('joined');
    await send(ana, chat, 'three', 'three');
    await sleep(200);
    release();
    await eventually(() => expect(ana.of('send').filter(({ state }) => state === 'sent')).toHaveLength(3));
    expect(api.asked('sendText').map(({ body }) => body.text)).toEqual(['one', 'two', 'three']);
  });

  it('goes to the address from which the person wrote the last time', async () => {
    api.add({ conversation: 'from the private one' }, { from: ANA_HIDDEN, key: { remoteJidAlt: ANA } });
    await ana.event('message');
    await send(ana, chat, 'first', 'hi');
    await ana.event('send', ({ state }) => state === 'sent');
    expect(api.asked('sendText')[0].body.number).toBe(ANA_HIDDEN);
  });

  it('keeps the order of a chat, and one that waits does not stop the others', async () => {
    api.add({ conversation: 'hello' }, { from: BEA, name: 'Bea' });
    await ana.event('chat', ({ name }) => name === 'Bea');
    let isFirst = true;
    api.answers.sendText = async (body) => {
      if (body.number === ANA && isFirst) {
        isFirst = false;
        await sleep(500);
      }
      return api.usual('sendText', body);
    };
    await send(ana, chat, 'one', 'one');
    await send(ana, chat, 'two', 'two');
    await send(ana, await ana.chat('Bea'), 'three', 'three');
    await eventually(() => expect(ana.of('send').filter(({ state }) => state === 'sent')).toHaveLength(3));
    expect(api.asked('sendText').map(({ body }) => body.text)).toEqual(['one', 'three', 'two']);
  });

  it('never sends twice with the same id', async () => {
    const all = await Promise.all([1, 2, 3].map(() => send(ana, chat, 'one', 'hi')));
    expect(all.map(({ status }) => status)).toEqual([202, 202, 202]);
    await ana.event('send', ({ state }) => state === 'sent');
    expect(await send(ana, chat, 'one', 'hi')).toMatchObject({ status: 202, state: 'sent' });
    expect(await send(ana, chat, 'one', 'something else')).toMatchObject({ status: 409, error: 'sentBefore' });
    const leo = await enter('leo');
    expect(await send(leo, chat, 'one', 'hi')).toMatchObject({ status: 409, error: 'sentBefore' });
    await ana.get(`sends/${idFor('one')}`, { method: 'DELETE' });
    expect(await send(ana, chat, 'one', 'hi')).toMatchObject({ status: 409, error: 'sentBefore' });
    expect(api.asked('sendText')).toHaveLength(1);
  });

  /** As YapYeti says them, in the files of this list: a text that changes there makes a refusal look like a doubt here. */
  const SAID_IN = [
    'src/api/services/send-limits.ts',
    'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
  ];
  it.each([
    ['minuteLimit', 429, 'Limite de mensagens em 60 segundos'],
    ['strangersLimit', 429, 'Limite de mensagens sem contato prévio em 24 horas'],
    ['dayLimit', 429, 'Limite de mensagens em 24 horas'],
    ['queueFull', 429, 'Fila de envio cheia'],
    ['queueFull', 429, 'Fila de envio ocupada'],
    ['stopped', 400, 'Envio suspenso: '],
    ['stopped', 400, 'Error: Envio suspenso: '],
    ['stopped', 400, 'Conexão suspensa: '],
    ['notInGroup', 404, 'Group not found'],
    ['whatsappFailed', 503, 'WhatsApp limitou a leitura do grupo: nada foi enviado'],
    ['whatsappFailed', 503, 'The group could not be read, nothing was sent'],
    ['notOnWhatsApp', 400, { jid: ANA, exists: false, number: ANA }],
  ])('says %s, and that it did not leave, for %i "%s"', async (error, status, message) => {
    if (typeof message === 'string')
      expect(
        SAID_IN.some((file) => readFileSync(file, 'utf8').includes(message.replace('Error: ', ''))),
        message,
      ).toBe(true);
    api.answers.sendText = () => ({
      status,
      body: { response: { message: [message] } },
      headers: { 'retry-after': '30' },
    });
    await send(ana, chat, 'one', 'hi');
    const ended = await ana.event('send');
    expect(ended).toMatchObject({ state: 'notSent', error, text: 'hi' });
    if (status === 429) expect(ended.retryAt - Date.now()).toBeGreaterThan(20_000);
  });

  it('sends once what YapYeti refused while it was starting, and says that it did not leave if it goes on', async () => {
    const message = ['The "shop" instance is not connected yet, and nothing was done', { nothingSent: true }];
    const starting = { status: 503, body: { response: { message } }, headers: { 'retry-after': '1' } };
    let refusals = 1;
    api.answers.sendText = (body) => (refusals-- > 0 ? starting : api.usual('sendText', body));
    await send(ana, chat, 'one', 'hi');
    expect(await ana.event('send')).toMatchObject({ state: 'sent' });
    expect(api.asked('sendText')).toHaveLength(2);
    expect(api.messages.filter(({ message }) => message.conversation === 'hi')).toHaveLength(1);

    refusals = Infinity;
    await send(ana, chat, 'two', 'hi');
    expect(await ana.event('send', ({ state }) => state === 'notSent')).toMatchObject({ error: 'whatsappFailed' });
  });

  it('a doubt about whether it left is never told as sure', async () => {
    api.answers.sendText = () => ({ status: 400, body: { response: { message: ['Something else, in other words'] } } });
    await send(ana, chat, 'one', 'hi');
    expect(await ana.event('send')).toMatchObject({ state: 'unknown' });
  });

  it('sends nothing without WhatsApp, or with the sends stopped', async () => {
    api.connection = 'close';
    await ana.event('status', ({ whatsapp }) => whatsapp === 'disconnected');
    expect(await send(ana, chat, 'one', 'hi')).toMatchObject({ status: 409, error: 'disconnected' });
    api.connection = 'open';
    api.sendStop = { reason: 'rate-overlimit' };
    await ana.event('status', ({ sending }) => sending === 'stopped');
    expect(await send(ana, chat, 'one', 'hi')).toMatchObject({ status: 409, error: 'stopped' });
    expect(api.asked('sendText')).toHaveLength(0);
  });

  it('stops only after what is on its way has its answer, and does not start what waits', async () => {
    api.answers.sendText = async (body) => {
      await sleep(800);
      return api.usual('sendText', body);
    };
    await send(ana, chat, 'one', 'one');
    await send(ana, chat, 'two', 'two');
    await eventually(() => expect(api.asked('sendText')).toHaveLength(1));
    panel.child.kill('SIGTERM');
    expect(await ana.event('send', ({ state }) => state === 'sent')).toMatchObject({ text: 'one' });
    expect(await ana.event('send', ({ state }) => state === 'notSent')).toMatchObject({
      text: 'two',
      error: 'panelStopped',
    });
    await eventually(() => expect(panel.child.exitCode).toBe(0));
    expect(api.asked('sendText')).toHaveLength(1);
  });
});

it('gives a code for the same number again after the connection ended and a QR was shown', async () => {
  api.connection = 'close';
  /** As in YapYeti: only the request that starts to connect takes the number. */
  let attempt: { pairingCode: string | null } | undefined;
  api.answers.connect = () => {
    api.connection = 'connecting';
    attempt ??= { pairingCode: api.asked('connect').at(-1).query.get('number') ? 'ABCD1234' : null };
    return { status: 200, body: { base64: 'data:image/png;base64,iVBORw0KGgo=', ...attempt } };
  };
  const end = () => {
    api.connection = 'close';
    attempt = undefined;
  };
  api.answers.logout = () => {
    end();
    return { status: 200 };
  };
  await start();
  const connect = (body = {}) => ana.get('connection/connect', { body });
  expect(await connect({ number: '15550100000' })).toMatchObject({ state: 'code', code: 'ABCD1234' });
  // WhatsApp counts the codes that are asked for.
  expect(api.asked('connect')).toHaveLength(1);
  end();
  expect(await connect()).toMatchObject({ state: 'qr' });
  expect(await connect({ number: '15550100000' })).toMatchObject({ state: 'code' });
  // The one that is waiting is not started again each time that the page asks.
  await connect({ number: '15550100000' });
  expect(api.asked('logout')).toHaveLength(1);
});
