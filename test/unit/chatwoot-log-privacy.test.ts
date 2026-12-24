import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@figuro/chatwoot-sdk/dist/core/request', () => ({ request: vi.fn(async () => ({ payload: [] })) }));
vi.mock('@api/server.module', () => ({}));

import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { ConfigService } from '@config/env.config';

const phone = ['3460', '0000123'].join('');
const instance = { instanceName: 'cw-log', instanceId: 'instance-id' };
const provider = { accountId: 1, url: 'http://chatwoot.local', token: 'chatwoot-secret', nameInbox: 'inbox' };

afterEach(() => vi.restoreAllMocks());

function build() {
  const failure = Object.assign(new Error(`Request failed for ${phone}`), {
    config: { headers: { api_access_token: provider.token }, data: 'private text' },
    response: { status: 422 },
  });
  const client = {
    contacts: { create: vi.fn().mockRejectedValue(failure), search: vi.fn().mockRejectedValue(failure) },
  };
  const service: any = new ChatwootService(
    { waInstances: { [instance.instanceName]: { profilePicture: async () => ({ profilePictureUrl: null }) } } } as any,
    new ConfigService(),
    { message: { findFirst: async () => null } } as any,
    { has: async () => false, get: async () => null, set: async () => null, delete: async () => null } as any,
  );
  vi.spyOn(service, 'clientCw').mockImplementation(async () => {
    service.provider = provider;
    return client;
  });
  vi.spyOn(service, 'getInbox').mockResolvedValue({ id: 7 });
  return service;
}

it('keeps phones, messages, names and tokens out of the Chatwoot log', async () => {
  const printed: string[] = [];
  const { inspect } = await import('node:util');
  vi.spyOn(console, 'log').mockImplementation((...args) => {
    printed.push(args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 10 }))).join(' '));
  });
  const service = build();

  await service.eventWhatsapp('messages.upsert', instance, {
    key: { id: 'MESSAGE-ID', remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
    pushName: 'Private Name',
    messageType: 'conversation',
    message: { conversation: 'private text' },
  });
  await service.createContact(instance, phone, 7, false, 'Private Name', null, `${phone}@s.whatsapp.net`);

  const log = printed.join('\n');
  expect(log).toContain('MESSAGE-ID');
  expect(log).toContain('***0123');
  for (const secret of [phone, 'private text', 'Private Name', provider.token]) expect(log).not.toContain(secret);
});
