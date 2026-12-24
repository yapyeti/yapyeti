import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';

afterEach(() => vi.restoreAllMocks());

it.each([
  ['en', 'en'],
  ['es', 'es'],
  ['pt-BR', 'pt'],
  ['pt_BR.UTF-8', 'pt'],
  ['en_US:en', 'en'],
  // Not a language: OpenAI finds it out by itself.
  ['C.UTF-8', null],
])('with LANGUAGE=%s an audio is transcribed in %s', async (LANGUAGE, sent) => {
  const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { text: 'hola' } });
  const service: any = Object.assign(Object.create(OpenaiService.prototype), {
    configService: { get: (key: string) => (key === 'LANGUAGE' ? LANGUAGE : {}) },
    prismaRepository: {
      openaiSetting: { findFirst: async () => ({ openaiCredsId: 'c' }) },
      openaiCreds: { findFirst: async () => ({ apiKey: 'k' }) },
    },
  });
  expect(await service.speechToText({ message: { base64: 'AAAA' } }, { instanceId: 'a' })).toBe('hola');
  const body = (post.mock.calls[0][1] as any).getBuffer().toString('latin1');
  expect(body.match(/name="language"\r\n\r\n(.*)\r\n/)?.[1] ?? null).toBe(sent);
});
