import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TypebotService } from '@api/integrations/chatbot/typebot/services/typebot.service';

vi.mock('@api/server.module', () => ({}));

const GLOBAL_KEY = 'global-key-of-the-server';
const instance = { id: 'id-a', name: 'a', token: 'token-of-a', number: '1' } as any;

function build(apiVersion: string) {
  const create = vi.fn(async ({ data }: any) => ({ id: 'session', ...data }));
  const sendDataWebhook = vi.fn();
  const config: Record<string, unknown> = {
    TYPEBOT: { ENABLED: true, API_VERSION: apiVersion },
    SERVER: { URL: 'https://api.example' },
    AUTHENTICATION: { API_KEY: { KEY: GLOBAL_KEY } },
  };
  const service = new TypebotService(
    { waInstances: { a: { sendDataWebhook } } } as any,
    { get: (key: string) => config[key] } as any,
    { integrationSession: { create, updateMany: vi.fn(), deleteMany: vi.fn() } } as any,
    {} as any,
  );
  return { service, create, sendDataWebhook };
}

afterEach(() => vi.restoreAllMocks());

describe.each(['latest', 'v1'])('Typebot session with API version %s', (version) => {
  it('sends the key of the instance and stores none', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { sessionId: 'remote' } });
    const { service, create, sendDataWebhook } = build(version);

    const result = await service.createNewSession(instance, {
      url: 'https://typebot.example',
      typebot: 'flow',
      remoteJid: '00000000001@s.whatsapp.net',
      botId: 'bot',
      prefilledVariables: { plan: 'basic' },
    });

    const body: any = post.mock.calls[0][1];
    const { prefilledVariables } = version === 'latest' ? body : body.startParams;
    expect(prefilledVariables).toMatchObject({ apiKey: 'token-of-a', instanceName: 'a', plan: 'basic' });

    expect(create.mock.calls[0][0].data.parameters).toMatchObject({ instanceName: 'a', plan: 'basic' });
    expect(create.mock.calls[0][0].data.parameters).not.toHaveProperty('apiKey');

    const everything = JSON.stringify([post.mock.calls, create.mock.calls, sendDataWebhook.mock.calls, result]);
    expect(everything).not.toContain(GLOBAL_KEY);
  });
});
