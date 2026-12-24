import { validate } from 'jsonschema';
import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';
import { buttonsMessageSchema } from '@validate/validate.schema';

const number = '2001';
const buttons = [{ type: 'reply', displayText: 'Yes', id: 'yes' }];

const service: any = Object.assign(Object.create(BaileysStartupService.prototype), {
  mapType: new Map(),
  mapKeyType: new Map(),
  sendMessageWithTyping: async (_number: string, message: any) => message.interactiveMessage,
});

const text = async (data: object) => (await service.buttonMessage({ number, buttons, ...data })).body?.text;

it('buttons show only the texts they were given', async () => {
  expect(await text({ title: 'Your order', description: 'Right?' })).toBe('*Your order*\n\nRight?');
  expect(await text({ title: 'Your order' })).toBe('*Your order*');
  expect(await text({ description: 'Right?' })).toBe('Right?');
  expect(await text({})).toBeUndefined();
});

it('a message with buttons needs them where WhatsApp shows them', async () => {
  // Each kind of instance says it: your own channel has always taken a message without them.
  expect(validate({ number, title: 'T' }, buttonsMessageSchema).valid).toBe(true);
  for (const channel of [service, Object.create(BusinessStartupService.prototype)])
    await expect(channel.buttonMessage({ number, title: 'T' })).rejects.toMatchObject({ status: 400 });
  expect(validate({ number, title: 'T', buttons }, buttonsMessageSchema).valid).toBe(true);
});

it('a card shows its title, and a single one also the text of the message', async () => {
  const send = (...cards: object[]) =>
    service.carouselMessage({ number, body: 'This week', cards: cards.map((card) => ({ buttons, ...card })) });

  const several = await send({ title: 'Desk', body: 'Oak' }, { body: 'Chair' });
  expect(several.body.text).toBe('This week');
  expect(several.carouselMessage.cards.map((card: any) => card.body.text)).toEqual(['*Desk*\n\nOak', 'Chair']);

  expect((await send({ title: 'Desk', body: 'Oak' })).body.text).toBe('This week\n\n*Desk*\n\nOak');
});
