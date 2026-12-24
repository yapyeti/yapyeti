import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ waMonitor: {}, chatbotController: { emit: vi.fn() } }));

import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import i18next from '@utils/i18n';

afterEach(() => vi.restoreAllMocks());

const ANA = '2001@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';

/** What Chatwoot gets of a document whose file is refused. */
async function received(message: any, key: any = {}) {
  const service: any = Object.create(ChatwootService.prototype);
  const getBase64FromMediaMessage = vi.fn(async () => {
    throw new Error('The file is larger than 200 MB');
  });
  Object.assign(service, {
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    waMonitor: { waInstances: { one: { getBase64FromMediaMessage } } },
    configService: { get: () => ({}) },
    provider: {},
    clientCw: async () => ({}),
    isExcluded: async () => false,
    isImportHistoryAvailable: () => false,
    createConversation: async () => 7,
    createMessage: vi.fn(async () => ({ id: 1 })),
    sendData: vi.fn(),
  });
  const answer = await service.handleWhatsappEvent(
    'messages.upsert',
    { instanceName: 'one', instanceId: 'id' },
    {
      key: { id: 'FILE', remoteJid: ANA, fromMe: false, ...key },
      pushName: 'Ana',
      messageType: Object.keys(message)[0],
      message,
    },
  );
  expect(service.logger.error).not.toHaveBeenCalled();
  expect(service.sendData).not.toHaveBeenCalled();
  expect(answer).toEqual({ id: 1 });
  expect(service.createMessage).toHaveBeenCalledTimes(1);
  const [, conversation, text, type] = service.createMessage.mock.calls[0];
  expect([conversation, type]).toEqual([7, 'incoming']);
  return text as string;
}

it('shows the text of a file that is refused, and that the file did not come', async () => {
  const note = i18next.t('cw.message.fileNotReceived');
  expect(note).not.toBe('cw.message.fileNotReceived');
  const picture = { imageMessage: { caption: 'the invoice', mimetype: 'image/jpeg' } };
  expect(await received(picture)).toBe(`the invoice\n\n${note}`);
  expect(await received({ audioMessage: { mimetype: 'audio/ogg' } })).toContain(note);
  const inGroup = await received(picture, { remoteJid: GROUP, participant: '34600000001@s.whatsapp.net' });
  expect(inGroup).toContain('Ana');
  expect(inGroup).toContain(note);
});
