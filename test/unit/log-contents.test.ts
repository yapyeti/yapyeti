import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspect } from 'util';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';
import { ChatbotController } from '@api/integrations/chatbot/chatbot.controller';
import { DifyService } from '@api/integrations/chatbot/dify/services/dify.service';
import { EvoaiService } from '@api/integrations/chatbot/evoai/services/evoai.service';
import { N8nService } from '@api/integrations/chatbot/n8n/services/n8n.service';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { TypebotService } from '@api/integrations/chatbot/typebot/services/typebot.service';
import { ConfigService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import axios from 'axios';

const SECRET = 'texto-privado-123';
const written: unknown[][] = [];
const logged = () => written.map((args) => args.map((arg) => inspect(arg, { depth: 10 })).join(' ')).join('\n');

beforeEach(() => {
  written.length = 0;
  for (const method of ['log', 'error'] as const)
    vi.spyOn(console, method).mockImplementation((...args) => void written.push(args));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what the logger keeps of an error', () => {
  it('leaves out the body, the headers and the query of a failed request', () => {
    const config: any = {
      method: 'post',
      url: `https://api.example.test/path?token=${SECRET}`,
      data: JSON.stringify({ text: SECRET }),
      headers: { Authorization: SECRET },
    };
    const error = new AxiosError('Request failed with status code 400', 'ERR_BAD_REQUEST', config, {}, {
      status: 400,
      data: { echo: SECRET },
    } as any);

    for (const value of [error, ['Sending failed', error], { origin: 'x', error }]) new Logger('T').error(value);

    expect(logged()).not.toContain(SECRET);
    expect(logged().match(/ERR_BAD_REQUEST 400: Request failed.*POST https:\/\/api\.example\.test/g)).toHaveLength(3);
  });

  it('leaves out the query that Prisma repeats, also inside a text', () => {
    const message = `\nInvalid \`prisma.message.create()\` invocation:\n\n{ data: { text: "${SECRET}" } }\n\nUnique constraint failed`;
    const error = Object.assign(new Error(message), { name: 'PrismaClientKnownRequestError', code: 'P2002' });

    new Logger('T').error(error);
    new Logger('T').error(`Not saved: ${error.message}`);

    expect(logged()).not.toContain(SECRET);
    expect(logged().match(/Unique constraint failed/g)).toHaveLength(2);
  });

  it('leaves out what any other error carries besides its reason', () => {
    const request = { method: 'POST', body: { content: SECRET } };
    const error = Object.assign(new Error('Unprocessable Entity'), { status: 422, request });

    new Logger('T').error(error);
    new Logger('T').error(new Error('Not sent', { cause: error }));

    expect(logged()).not.toContain(SECRET);
    expect(logged().match(/422 Error: Unprocessable Entity/g)).toHaveLength(2);
  });

  it('ends with values that contain themselves', () => {
    const value: any = { event: 'loop' };
    value.self = [value];
    const error: any = new Error('loop');
    error.cause = error;

    expect(new Logger('T').error(value)).toBeUndefined();
    expect(new Logger('T').error(error)).toBeUndefined();
  });

  it('keeps the rest as it is', () => {
    new Logger('T').error(new TypeError('x is not a function'));
    new Logger('T').log({ event: 'messages.upsert', count: 2 });

    expect(logged()).toMatch(/TypeError: x is not a function[\s\S]*at /);
    expect(logged()).toContain("{ event: 'messages.upsert', count: 2 }");
  });
});

// The error of axios repeats the request: its body has the token of the instance and its headers the key of the bot.
function failingBot(Service: any) {
  vi.spyOn(axios, 'post').mockImplementation(async (url, data, config) => {
    throw new AxiosError('timeout exceeded', 'ECONNABORTED', { ...config, url, data, method: 'post' } as any);
  });
  const service = Object.create(Service.prototype);
  Object.assign(service, { logger: new Logger('T'), configService: new ConfigService(), prismaRepository: {} });
  service.whileTyping = (_instance: unknown, _jid: unknown, run: () => unknown) => run();
  return { service, instance: { instanceName: 'i', instanceId: 'id', token: SECRET } };
}

describe('the text of a message is not logged', () => {
  it('while the bots wait for more messages', () => {
    vi.useFakeTimers();
    const controller = new ChatbotController({} as any, {} as any);
    const answer = vi.fn();

    controller.processDebounce({}, SECRET, 'k', 1, answer);
    const waiting = {};
    controller.processDebounce(waiting, SECRET, 'k', 1, answer);
    controller.processDebounce(waiting, SECRET, 'k', 1, answer);
    vi.runAllTimers();

    expect(answer).toHaveBeenLastCalledWith(`${SECRET}\n${SECRET}`);
    expect(logged()).toContain('Debounce complete');
    expect(logged()).not.toContain(SECRET);
  });

  it('when the Cloud API receives it', async () => {
    const service = Object.create(BusinessStartupService.prototype);
    const messageHandle = vi.fn();
    Object.assign(service, {
      logger: new Logger('T'),
      configService: new ConfigService(),
      findSettings: vi.fn(),
      messageHandle,
    });

    await service.eventHandler({ messages: [{ type: 'text', text: { body: SECRET } }] });

    expect(messageHandle).toHaveBeenCalledTimes(1);
    expect(logged()).toContain('text');
    expect(logged()).not.toContain(SECRET);
  });

  it.each([
    ['EvoAI', EvoaiService, { agentUrl: 'https://bot.example.test' }],
    ['OpenAI', OpenaiService, { botType: 'chatCompletion', model: 'm', openaiCredsId: 'c', systemMessages: [SECRET] }],
  ])('when %s answers it', async (_name, Service: any, bot) => {
    const service = Object.create(Service.prototype);
    const answer = { choices: [{ message: { content: SECRET } }] };
    const sent = vi.fn();
    vi.spyOn(axios, 'post').mockResolvedValue({
      data: { result: { artifacts: [{ parts: [{ type: 'text', text: SECRET }] }] } },
    });
    Object.assign(service, {
      logger: new Logger('T'),
      configService: new ConfigService(),
      client: { chat: { completions: { create: async () => answer } } },
      whileTyping: (_instance: unknown, _jid: unknown, run: () => unknown) => run(),
      sendMessageWhatsApp: sent,
      initClient: vi.fn(),
      prismaRepository: {
        openaiCreds: { findUnique: async () => ({ apiKey: 'k' }), findFirst: async () => ({ apiKey: 'k' }) },
        integrationSession: { findFirst: async () => null, update: vi.fn() },
      },
    });

    await service.sendMessageToBot(
      { instanceName: 'i', instanceId: 'id' },
      { id: 's', sessionId: 'jid' },
      {},
      bot,
      '34600000000@s.whatsapp.net',
      'name',
      SECRET,
      { key: { id: 'M' } },
    );

    expect(JSON.stringify(sent.mock.calls)).toContain(SECRET);
    expect(logged()).not.toBe('');
    expect(logged()).not.toContain(SECRET);
  });

  it('when OpenAI hears it in an audio', async () => {
    const service = Object.create(OpenaiService.prototype);
    const prismaRepository = {
      openaiCreds: { findFirst: async () => ({ apiKey: 'k' }) },
      integrationSession: { findFirst: async () => null },
    };
    const sendMessageToBot = vi.fn();
    Object.assign(service, {
      logger: new Logger('T'),
      prismaRepository,
      initClient: vi.fn(),
      speechToText: async () => SECRET,
      sendMessageToBot,
    });

    const session = { id: 's', status: 'opened', updatedAt: new Date() };
    const audio = { message: { audioMessage: {} } };
    await service.process({}, 'jid', {}, session, {}, 'audioMessage|M', 'name', audio);

    expect(JSON.stringify(sendMessageToBot.mock.calls)).toContain(SECRET);
    expect(logged()).toContain('Audio transcribed');
    expect(logged()).not.toContain(SECRET);
  });

  it.each([
    ['Dify', DifyService, { apiUrl: 'https://bot.example.test', apiKey: SECRET, botType: 'chatBot' }],
    ['N8n', N8nService, { webhookUrl: 'https://bot.example.test', basicAuthUser: 'u', basicAuthPass: SECRET }],
  ])('nor the keys, when the server of a %s bot fails', async (_name, Service: any, bot) => {
    const { service, instance } = failingBot(Service);
    await service.sendMessageToBot(instance, { id: 's', sessionId: 'jid' }, {}, bot, 'jid', SECRET, SECRET, {});

    expect(logged()).toContain('ECONNABORTED');
    expect(logged()).not.toContain(SECRET);
  });

  it('nor the keys, when the server of a Typebot bot fails', async () => {
    const { service } = failingBot(TypebotService);
    const bot = { url: 'https://bot.example.test', typebot: 'flow', remoteJid: 'jid', pushName: SECRET };
    const integrationSession = { create: async () => ({ id: 's' }), deleteMany: async () => ({ count: 1 }) };
    Object.assign(service, { prismaRepository: { integrationSession }, starts: new Map() });
    await service.createNewSession({ id: 'id', name: 'i', token: SECRET }, bot);

    expect(logged()).toContain('ECONNABORTED');
    expect(logged()).not.toContain(SECRET);
  });
});
