import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { DifyService } from '@api/integrations/chatbot/dify/services/dify.service';
import { EvoaiService } from '@api/integrations/chatbot/evoai/services/evoai.service';
import { EvolutionBotService } from '@api/integrations/chatbot/evolutionBot/services/evolutionBot.service';
import { FlowiseService } from '@api/integrations/chatbot/flowise/services/flowise.service';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { configService } from '@config/env.config';
import axios from 'axios';

const jid = '1001@s.whatsapp.net';
let log: string[];
let instance: any;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  log = [];
  instance = {
    integration: 'WHATSAPP-BAILEYS',
    instanceName: 'a',
    whileTyping: async (to: string, run: () => Promise<unknown>) => {
      log.push(`typing ${to}`);
      try {
        return await run();
      } finally {
        log.push('stopped');
      }
    },
    textMessage: async () => void log.push('sent'),
  };
});

const prisma: any = { integrationSession: { update: vi.fn(), create: vi.fn(), findFirst: vi.fn() } };
const session = { id: 's', sessionId: 's' };
const create = (Service: any) => {
  const service = new Service({ waInstances: {} }, prisma, configService, {});
  service.sendMessageWhatsApp = vi.fn(async () => void log.push('answer'));
  return service;
};
const ask = (Service: any, bot: object) =>
  create(Service).sendMessageToBot(instance, session, {}, bot, jid, 'name', 'hello', { key: { id: 'M' } });

it.each([
  ['Dify', DifyService, { botType: 'chatBot', apiUrl: 'x' }, { answer: 'hola' }],
  ['Dify text generator', DifyService, { botType: 'textGenerator', apiUrl: 'x' }, { answer: 'hola' }],
  ['Dify agent', DifyService, { botType: 'agent', apiUrl: 'x' }, 'data: {"event":"agent_message","answer":"hola"}'],
  ['Flowise', FlowiseService, { apiUrl: 'x' }, { text: 'hola' }],
  ['Evolution Bot', EvolutionBotService, { apiUrl: 'x' }, { message: 'hola' }],
  ['EvoAI', EvoaiService, { agentUrl: 'x' }, { result: { artifacts: [{ parts: [{ type: 'text', text: 'hola' }] }] } }],
])('%s types while its provider thinks, and answers', async (_name, Service, bot, data) => {
  vi.spyOn(axios, 'post').mockImplementation(async (url) => {
    // The telemetry posts too, to its own address.
    if (url.startsWith('x')) log.push('asked');
    return { data };
  });
  await ask(Service, bot);
  expect(log).toEqual([`typing ${jid}`, 'asked', 'stopped', 'answer']);
});

it('stops typing when the provider fails', async () => {
  vi.spyOn(axios, 'post').mockRejectedValue(new Error('down'));
  await ask(EvolutionBotService, { apiUrl: 'x' });
  expect(log).toEqual([`typing ${jid}`, 'stopped']);
});

it('OpenAI types while it completes the chat', async () => {
  const service = create(OpenaiService);
  const complete = async () => {
    log.push('asked');
    return { choices: [{ message: { content: 'hola' } }] };
  };
  service.client = { chat: { completions: { create: complete } } };
  const answer = await service.processChatCompletionMessage(instance, { model: 'm' }, jid, 'hello', undefined);
  expect(answer).toBe('hola');
  expect(log).toEqual([`typing ${jid}`, 'asked', 'stopped']);
});

it.each([
  [false, [`typing ${jid}`, 'stopped', 'sent']],
  // The human pace types on its own.
  [true, ['sent']],
])('does not keep a notice of its own while the reply is sent (pace %s)', async (paced, expected) => {
  instance.isPaced = async () => paced;
  const service: any = new EvolutionBotService({ waInstances: {} } as any, prisma, configService, {} as any);
  await service.sendSingleMessage(instance, jid, 'hola', {});
  expect(log).toEqual(expected);
});
