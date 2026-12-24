import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { TypebotService } from '@api/integrations/chatbot/typebot/services/typebot.service';

const service: any = Object.create(TypebotService.prototype);
const chat = '34600000001@s.whatsapp.net';

async function read(method: 'processListMessage' | 'processButtonMessage', text: string) {
  const send = vi.fn(async (_message: any) => undefined);
  await service[method]({ listMessage: send, buttonMessage: send }, text, chat);
  return send.mock.calls[0][0];
}

describe('a text of a flow with the marks of a list or of buttons', () => {
  it('gives the list that the flow wrote', async () => {
    const text =
      '[list]\n[title]Menu\n[description]Choose one\n[buttonText]Open\n[footerText]Shop\n[menu]\n' +
      '[section]\ntitle: Drinks\n[row]\ntitle: Water\ndescription: Still\nrowId: w1\n[/row]\n' +
      '[row]\ntitle: Tea\ndescription: Green\nrowId: t1\n[/row]\n[/section]\n' +
      '[section]\ntitle: Food\n[row]\ntitle: Bread\ndescription: Rye\nrowId: b1\n[/row]\n[/section]\n[/menu]';
    expect(await read('processListMessage', text)).toEqual({
      number: chat,
      title: 'Menu',
      description: 'Choose one',
      buttonText: 'Open',
      footerText: 'Shop',
      sections: [
        {
          title: 'Drinks',
          rows: [
            { title: 'Water', description: 'Still', rowId: 'w1' },
            { title: 'Tea', description: 'Green', rowId: 't1' },
          ],
        },
        { title: 'Food', rows: [{ title: 'Bread', description: 'Rye', rowId: 'b1' }] },
      ],
    });
  });

  it('gives the buttons that the flow wrote', async () => {
    const text =
      '[buttons]\n[thumbnailUrl]https://shop.example/a.jpg\n[title]Order\n[description]Ready\n[footer]Shop\n' +
      '[url]\ndisplayText: Web\nurl: https://shop.example\n[reply]\ndisplayText: Yes\nid: yes\n' +
      '[call]\ndisplayText: Call\nphone: 100\n[copy]\ndisplayText: Copy\ncopyCode: ABC\n' +
      '[pix]\ncurrency: BRL\nname: Shop\nkeyType: random\nkey: 1';
    expect(await read('processButtonMessage', text)).toEqual({
      number: chat,
      thumbnailUrl: 'https://shop.example/a.jpg',
      title: 'Order',
      description: 'Ready',
      footer: 'Shop',
      buttons: [
        { type: 'reply', displayText: 'Yes', id: 'yes' },
        { type: 'pix', currency: 'BRL', name: 'Shop', keyType: 'random', key: '1' },
        { type: 'copy', displayText: 'Copy', copyCode: 'ABC' },
        { type: 'call', displayText: 'Call', phoneNumber: '100' },
        { type: 'url', displayText: 'Web', url: 'https://shop.example' },
      ],
    });
  });

  it.each([
    ['the title when the description is missing', '[list]\n[title]Menu\n[menu]\n[/menu]'],
    ['the sections when the menu does not end', '[list]\n[menu]\n[section]\ntitle: Drinks\n[/section]'],
  ])('leaves out %s', async (_what, text) => {
    expect(await read('processListMessage', text)).toMatchObject({ title: '', sections: [] });
  });

  it('leaves out a field that ends as Windows does, and reads the last one without an end', async () => {
    const { buttons } = await read('processButtonMessage', '[buttons]\n[reply]\ndisplayText: Yes\r\nid: yes');
    expect(buttons).toEqual([{ type: 'reply', displayText: undefined, id: 'yes' }]);
  });
});
