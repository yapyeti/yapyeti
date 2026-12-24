import { afterAll, beforeAll, expect, it } from 'vitest';

import { allPages, CHAT, checkTies, newestFirst, storeTies } from '../fixtures/pages';
import { type Delivery, startDelivery } from '../support/delivery';

let app: Delivery;
beforeAll(async () => {
  app = await startDelivery();
});
afterAll(() => app?.stop());

it('gives 50 messages of the same second in pages of ten, each one once', async () => {
  const phone = await app.start('pages');
  await storeTies(app.db, phone.id);
  const found = await allPages(async (page) => {
    const where = { key: { remoteJid: CHAT } };
    const { status, body } = await phone.post('/chat/findMessages', { where, page, offset: 10 });
    expect([status, body.messages.total, body.messages.pages]).toEqual([200, 50, 5]);
    return body.messages.records.map(({ id }: any) => id);
  });
  expect(found).toEqual(newestFirst);

  const { BusinessStartupService } = await import('@api/integrations/channel/meta/whatsapp.business.service');
  const official = Object.assign(Object.create(BusinessStartupService.prototype), {
    prismaRepository: app.db,
    instance: { id: phone.id },
  });
  await checkTies(app.db, phone.service, official);
});
