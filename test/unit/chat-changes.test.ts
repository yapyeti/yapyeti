import { validate } from 'jsonschema';
import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() }, waMonitor: {} }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import * as server from '@api/server.module';
import { markChatUnreadSchema } from '@validate/validate.schema';

const chat = '2001@s.whatsapp.net';
const stored = { key: { id: 'A', remoteJid: chat, fromMe: false }, messageTimestamp: 1700000000 };

function service(extra: object = {}, rows: (typeof stored)[] = [stored]) {
  return Object.assign(Object.create(BaileysStartupService.prototype), {
    instance: { name: 'a' },
    logger: { error: vi.fn(), verbose: vi.fn() },
    client: { chatModify: vi.fn(async () => undefined) },
    instanceId: 'id-a',
    prismaRepository: {
      message: {
        findMany: vi.fn(async ({ where, orderBy }: any) => {
          expect([where.instanceId, orderBy]).toEqual(['id-a', { messageTimestamp: 'desc' }]);
          const found = rows.filter((row: any) =>
            where.OR.some(({ key }: any) => row.key[[key.path].flat()[0].replace('$.', '')] === key.equals),
          );
          return found.sort((a, b) => b.messageTimestamp - a.messageTimestamp).slice(0, 1);
        }),
      },
    },
    ...extra,
  }) as any;
}

it('says if the chat is archived now', async () => {
  const one = service();
  expect(await one.archiveChat({ chat, archive: true })).toEqual({ chatId: chat, archived: true });
  expect(await one.archiveChat({ chat, archive: false })).toEqual({ chatId: chat, archived: false });
  expect(one.client.chatModify.mock.calls.map(([change]: any) => change.archive)).toEqual([true, false]);
});

it('marks a chat as unread from its last stored message', async () => {
  expect(validate({ chat }, markChatUnreadSchema).valid).toBe(true);

  const one = service();
  expect(await one.markChatUnread({ chat })).toEqual({ chatId: chat, markedChatUnread: true });
  expect(await one.markChatUnread({ lastMessage: stored })).toEqual({ chatId: chat, markedChatUnread: true });
  for (const [change] of one.client.chatModify.mock.calls)
    expect(change).toEqual({ markRead: false, lastMessages: [stored] });
});

it.each(['archiveChat', 'markChatUnread'])('%s takes a chat by its number', async (method) => {
  const one = service();
  await one[method]({ chat: '2001', archive: true });
  expect(one.client.chatModify).toHaveBeenCalledWith(expect.objectContaining({ lastMessages: [stored] }), chat);
});

it.each(['archiveChat', 'markChatUnread'])('%s finds a chat that came with the private id of the contact', async (method) => {
  const lid = '7001@lid';
  const last = { key: { id: 'B', remoteJid: lid, remoteJidAlt: chat, fromMe: false }, messageTimestamp: 1700000500 };
  const one = service({}, [stored, last]);
  expect(await one[method]({ chat: '2001', archive: true })).toMatchObject({ chatId: '2001' });
  expect(one.client.chatModify).toHaveBeenCalledWith(expect.objectContaining({ lastMessages: [last] }), lid);
});

it.each(['archiveChat', 'markChatUnread'])('%s finds a number that is stored with its other writing', async (method) => {
  const jid = ['5531', '987654321@s.whatsapp.net'].join('');
  const one = service({}, [{ ...stored, key: { ...stored.key, remoteJid: jid } }]);
  await one[method]({ chat: jid.split('@')[0], archive: true });
  expect(one.client.chatModify).toHaveBeenCalledWith(expect.anything(), jid);
});

it('gives the time in seconds to a message that came without it', async () => {
  const one = service();
  await one.markChatUnread({ lastMessage: { key: stored.key } });
  const [{ lastMessages }] = one.client.chatModify.mock.calls[0];
  expect(Math.abs(lastMessages[0].messageTimestamp - Date.now() / 1000)).toBeLessThan(5);
});

it.each(['archiveChat', 'markChatUnread'])('%s says what is missing', async (method) => {
  await expect(service()[method]({ archive: true })).rejects.toMatchObject({ status: 400 });
  await expect(service()[method]({ archive: true, chat: '2002@s.whatsapp.net' })).rejects.toMatchObject({ status: 404 });
});

it('gives the profile of the account itself when there is no number', async () => {
  const own = { profileName: 'Shop', profilePicUrl: 'https://example.com/own.jpg', connectionStatus: 'open' };
  Object.assign(server.waMonitor, { instanceInfo: vi.fn(async () => [own]) });
  const one = service({
    client: { user: { id: '1000:4@s.whatsapp.net' }, fetchStatus: async () => [{ id: '1000@s.whatsapp.net', status: { status: 'Open today', setAt: new Date() } }] },
    whatsappNumber: async () => [{ exists: true, jid: '1000@s.whatsapp.net' }],
    fetchBusinessProfile: async () => ({ isBusiness: false }),
  });

  expect(await one.fetchProfile('a')).toMatchObject({
    name: 'Shop',
    picture: 'https://example.com/own.jpg',
    status: 'Open today',
    numberExists: true,
  });
});
