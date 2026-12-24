import { generateWAMessageContent, proto } from 'baileys';
import sharp from 'sharp';
import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { mentionInPoll } from '@utils/pollMentions';

const GROUP = '120363000000000001@g.us';
const PEOPLE = ['2001@s.whatsapp.net', '2002@s.whatsapp.net'];
const buttons = [{ type: 'reply', displayText: 'Yes', id: 'yes' }];

let file: string;
beforeAll(async () => {
  const picture = sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } });
  file = (await picture.png().toBuffer()).toString('base64');
});

const sends: Record<string, () => object> = {
  textMessage: () => ({ text: 'Hello' }),
  locationMessage: () => ({ latitude: 1, longitude: 2 }),
  audioWhatsapp: () => ({ audio: file, encoding: false }),
  mediaSticker: () => ({ sticker: file }),
  pollMessage: () => ({ name: 'Day?', selectableCount: 1, values: ['Monday', 'Tuesday'] }),
  listMessage: () => ({ title: 'T', buttonText: 'See', sections: [] }),
  buttonMessage: () => ({ title: 'T', buttons }),
  carouselMessage: () => ({ body: 'B', cards: [{ body: 'one', buttons }] }),
  productMessage: () => ({ productId: '1', businessOwnerJid: PEOPLE[0], productImage: file }),
};

/** Who is mentioned in what reaches WhatsApp. */
async function mentionedIn(method: string, options: object) {
  let sent: any;
  const upload = async () => ({ mediaUrl: 'https://mmg.whatsapp.net/x', directPath: '/x' });
  const service: any = Object.assign(Object.create(BaileysStartupService.prototype), {
    instance: { name: 'a', wuid: '1000@s.whatsapp.net' },
    logger: { error: vi.fn(), verbose: vi.fn(), warn: vi.fn() },
    mapType: new Map([['reply', 'quick_reply']]),
    mapKeyType: new Map(),
    client: {
      relayMessage: async (_to: string, message: any) => ((sent = message), 'ID'),
      sendMessage: async (_to: string, content: any) => {
        sent = await generateWAMessageContent(content, { upload, userJid: '1000@s.whatsapp.net' } as any);
        return { key: { id: 'ID' } };
      },
    },
    groupToSend: async () => ({ participants: PEOPLE.map((id) => ({ id })) }),
    generateLinkPreview: async () => undefined,
    recordAcceptedMessage: async (message: any) => message,
    afterEvents: vi.fn(),
  });
  await service[method]({ number: GROUP, ...sends[method](), ...options });
  mentionInPoll(sent);
  // As it is written: a field that WhatsApp does not have is lost here.
  sent = proto.Message.decode(proto.Message.encode(proto.Message.create(sent)).finish());
  const [content] = Object.values(sent).filter((part: any) => part?.contextInfo) as any[];
  return [...(content?.contextInfo.mentionedJid ?? [])];
}

it.each(Object.keys(sends))('%s mentions who it is told to', async (method) => {
  expect(await mentionedIn(method, { mentionsEveryOne: true })).toEqual(PEOPLE);
  expect(await mentionedIn(method, { everyOne: true })).toEqual(PEOPLE);
  expect(await mentionedIn(method, { mentioned: ['2002'] })).toEqual([PEOPLE[1]]);
  expect(await mentionedIn(method, {})).toEqual([]);
});
