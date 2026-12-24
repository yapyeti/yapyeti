import { expect } from 'vitest';

const SECOND = 1_700_000_000;
/** Of 0 to 49, in an order that is neither the one of the ids nor its reverse. */
const mixed = Array.from({ length: 50 }, (_, i) => (i * 37) % 50);
const idOf = (kind: string, n: number) => `${kind}-${String(n).padStart(2, '0')}`;
const ids = (kind: string) => mixed.map((n) => idOf(kind, n)).sort();

export const CHAT = '5000@s.whatsapp.net';
export const newestFirst = ids('same').reverse();

/** 50 messages of one chat in the same second, and 50 chats, channels, contacts and receipts that tie as well. */
export async function storeTies(db: any, instanceId: string) {
  const message = (id: string, remoteJid: string, messageTimestamp: number) => ({
    id,
    instanceId,
    key: { id: `K-${id}`, remoteJid, fromMe: false },
    messageType: 'conversation',
    message: { conversation: id },
    messageTimestamp,
    source: 'web' as const,
  });
  await db.message.createMany({
    data: [
      ...mixed.map((n) => message(idOf('same', n), CHAT, SECOND)),
      ...mixed.map((n) => message(idOf('chat', n), `${6000 + n}@s.whatsapp.net`, SECOND + 100)),
      ...mixed.map((n) => message(idOf('news', n), `${7000 + n}@newsletter`, SECOND + 200)),
    ],
  });
  await db.contact.createMany({
    data: mixed.map((n) => ({ id: idOf('contact', n), instanceId, remoteJid: `${8000 + n}@s.whatsapp.net` })),
  });
  await db.messageUpdate.createMany({
    data: mixed.map((n) => ({
      id: idOf('update', n),
      instanceId,
      messageId: idOf('same', n),
      keyId: `K-${idOf('same', n)}`,
      remoteJid: CHAT,
      fromMe: false,
      status: 'READ',
    })),
  });
}

/** What the five pages of ten give, one after another. */
export async function allPages(ask: (page: number) => Promise<string[]>) {
  const found: string[] = [];
  for (let page = 1; page <= 5; page++) found.push(...(await ask(page)));
  return found;
}

/** Each list by pages, with what `storeTies` left: everything comes, once, and always in the same order. */
export async function checkTies(db: any, web: any, official: any) {
  const where = { key: { remoteJid: CHAT } };
  for (const channel of [web, official]) {
    const messages = await allPages(async (page) => {
      const { records } = (await channel.fetchMessages({ where, page, offset: 10 })).messages;
      return records.map(({ id }: any) => id);
    });
    expect(messages).toEqual(newestFirst);
  }

  // Nobody orders the receipts nor the contacts: Prisma does it by id when it is asked for a part.
  const updates = await allPages(async (page) =>
    (await web.fetchStatusMessage({ where: { remoteJid: CHAT }, page, offset: 10 })).map(({ id }: any) => id),
  );
  expect(updates).toEqual(ids('update'));

  const contacts = await allPages(async (page) => {
    const found = (await web.fetchContacts({ where: {}, page, offset: 10 })).map(({ id }: any) => id);
    // An account in use: one that was already given changes before the next page.
    await db.contact.update({ where: { id: found[0] }, data: { pushName: `Changed ${page}` } });
    return found;
  });
  expect(contacts).toEqual(ids('contact'));

  const at = (seconds: number) => new Date((SECOND + seconds) * 1000).toISOString();
  const messageTimestamp = { gte: at(100), lte: at(100) };
  const chats = await allPages(async (page) => {
    const found = await web.fetchChats({ where: { messageTimestamp }, take: 10, skip: 10 * (page - 1) });
    return found.map(({ lastMessage }: any) => lastMessage.id);
  });
  expect(chats).toEqual(ids('chat').reverse());
  // The last of the same second is the same one in the list of chats and in the list of messages.
  expect(await web.fetchChats({ where: { remoteJid: CHAT } })).toMatchObject([{ lastMessage: { id: newestFirst[0] } }]);

  const channels = await allPages(async (page) => {
    const { records } = (await web.fetchChannels({ page, limit: 10 } as any)) as any;
    return records.map(({ remoteJid }: any) => remoteJid);
  });
  expect(channels).toEqual(mixed.map((n) => `${7000 + n}@newsletter`).sort().reverse());
}
