import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));
vi.mock('@api/integrations/storage/s3/libs/minio.server', () => ({
  uploadFile: vi.fn(),
  getObjectUrl: async () => 'https://files.example.test/note.ogg',
}));

import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';

afterEach(() => vi.restoreAllMocks());

it.each([
  ['without S3', false, { base64: Buffer.from('audio').toString('base64') }],
  ['with S3', true, { mediaUrl: 'https://files.example.test/note.ogg' }],
])('the voice note of a contact is transcribed with the settings of its instance, %s', async (_case, s3, note) => {
  const service = Object.create(BusinessStartupService.prototype);
  const speechToText = vi.fn(async () => 'hola');
  const sendDataWebhook = vi.fn();
  const config: Record<string, object> = { S3: { ENABLE: s3 }, OPENAI: { ENABLED: true }, CHATWOOT: {} };
  Object.assign(service, {
    instance: { name: 'cloud' },
    instanceId: 'instance-id',
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    configService: { get: (key: string) => config[key] ?? {} },
    localSettings: {},
    localWebhook: {},
    localChatwoot: {},
    openaiService: { speechToText },
    fetchMediaFromGraph: async () => ({
      result: { data: { mime_type: 'audio/ogg' }, headers: {} },
      buffer: { data: Buffer.from('audio') },
    }),
    downloadMediaMessage: async () => Buffer.from('audio'),
    sendDataWebhook,
    prismaRepository: {
      contact: { findFirst: async () => null, create: vi.fn() },
      message: { create: vi.fn(async ({ data }) => data) },
      media: { create: vi.fn() },
      openaiSetting: { findFirst: async () => ({ openaiCredsId: 'c', speechToText: true, OpenaiCreds: {} }) },
    },
  });

  await service.messageHandle(
    {
      metadata: { phone_number_id: '1' },
      messages: [{ id: 'm', from: '34600000001', type: 'audio', timestamp: '1', audio: { id: 'media' } }],
    },
    { SAVE_DATA: {} },
    {},
  );

  expect(speechToText).toHaveBeenCalledWith({ message: note }, service);
  expect(sendDataWebhook.mock.calls[0][1].message.speechToText).toBe('[audio] hola');
});
