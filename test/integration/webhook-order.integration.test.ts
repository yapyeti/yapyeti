import { afterAll, beforeAll, expect, it } from 'vitest';

import { type Delivery, incoming, startDelivery, upsert } from '../support/delivery';

let app: Delivery;
beforeAll(async () => {
  app = await startDelivery();
});
afterAll(() => app?.stop());

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('delivers the first event of an instance that comes while the database is down', async () => {
  // No event before the cut: the webhook settings of this instance have never been read.
  const phone = await app.start('first-event');
  app.database.cut();
  phone.raise({ 'presence.update': { id: '2001@s.whatsapp.net', presences: {} } });
  await wait(1000);
  app.database.restore();
  await phone.heard(() => expect(phone.hooks('presence.update')).toHaveLength(1), 10_000);
});

it('delivers the receipts of a message in the order they came, chat by chat', async () => {
  const phone = await app.start('order');
  const chats = Array.from({ length: 10 }, (_, n) => `30${n}@s.whatsapp.net`);
  // Each settings read takes a different time, as with a busy database.
  const { findUnique } = app.db.webhook;
  let reads = 0;
  app.db.webhook.findUnique = async (query: any) => {
    await wait([120, 0, 60][reads++ % 3]);
    return findUnique.call(app.db.webhook, query);
  };
  try {
    const messages = chats.map((chat) => incoming(chat, 'hola', { key: { fromMe: true } }));
    await phone.emit(upsert(...messages));
    for (const status of [3, 4]) {
      phone.raise({ 'messages.update': messages.map(({ key }) => ({ key, update: { status } })) });
    }
    await phone.settle();
    await phone.heard(() => expect(phone.hooks('messages.update')).toHaveLength(20), 10_000);
    for (const { key } of messages) {
      const own = phone.hooks('messages.update').filter((hook: any) => hook.keyId === key.id);
      expect(own.map((hook: any) => hook.status)).toEqual(['DELIVERY_ACK', 'READ']);
    }
  } finally {
    app.db.webhook.findUnique = findUnique;
  }
});
