import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const serverModule = vi.hoisted(() => ({
  evolutionBotController: null as any,
  typebotController: null as any,
  openaiController: null as any,
  difyController: null as any,
  n8nController: null as any,
  evoaiController: null as any,
  flowiseController: null as any,
}));
vi.mock('@api/server.module', () => serverModule);
vi.mock('@utils/sendTelemetry', () => ({ sendTelemetry: vi.fn() }));

import { ChatbotController } from '@api/integrations/chatbot/chatbot.controller';
import { configService } from '@config/env.config';
import axios from 'axios';

import { BOT_NAMES, type BotName, BOTS, CONTACT, startBots } from '../support/bots';

let api: ReturnType<typeof startBots>;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  api = startBots(serverModule);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

describe.each(BOT_NAMES)('%s', (name: BotName) => {
  it('answers a new conversation and goes on with it', async () => {
    api.add(name);
    await api.receive(name, 'hello');
    await api.receive(name, 'and more');

    expect(api.sent).toEqual(['hola', 'hola']);
    expect(api.sessions.rows).toHaveLength(1);
    expect(api.sessions.rows[0]).toMatchObject({ status: 'opened', awaitUser: true, type: BOTS[name].type });
  });

  it('stays silent in a paused conversation, however many messages come', async () => {
    // Also when the session is older than its limit: only the owner ends a pause.
    api.add(name, { expire: 5 });
    api.openSession(name, { status: 'paused', updatedAt: minutesAgo(60) });

    for (const text of ['one', 'two', 'bye', 'three']) await api.receive(name, text);
    await api.receive(name, { audioMessage: {} });

    expect(api.asked).toEqual([]);
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });

  it('does not answer over the operator who writes while it waits for more messages', async () => {
    vi.useFakeTimers();
    api.add(name, { debounceTime: 2, triggerType: 'keyword', triggerOperator: 'contains', triggerValue: 'price' });

    // The operator can also be the first to answer a new chat, when there is no session to pause.
    await api.receive(name, 'what is the price?');
    await api.receive(name, 'hi, I am Eva', { fromMe: true });
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.asked).toEqual([]);

    api.openSession(name);
    await api.receive(name, 'what is the price?');
    await api.receive(name, 'I will check it', { fromMe: true });
    await vi.advanceTimersByTimeAsync(3000);

    expect(api.asked).toEqual([]);
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });

  it.each([
    ['paused', { status: 'paused' }],
    ['closed', { status: 'closed' }],
    ['deleted', null],
  ])('does not answer a conversation %s through the API while it waits for more messages', async (_how, change) => {
    vi.useFakeTimers();
    api.add(name, { debounceTime: 2 });
    api.openSession(name);

    await api.receive(name, 'hello');
    if (change) Object.assign(api.sessions.rows[0], change);
    else api.sessions.rows.length = 0;
    await vi.advanceTimersByTimeAsync(3000);

    expect(api.asked).toEqual([]);
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows).toMatchObject(change ? [change] : []);
  });

  it.each([
    ['paused', { status: 'paused' }],
    ['closed', { status: 'closed' }],
    ['deleted', null],
  ])('does not send the answer to a conversation %s while its provider thinks', async (_how, change) => {
    api.add(name);
    api.openSession(name, { sessionId: name === 'typebot' ? '1-remote' : CONTACT });
    api.provider.answer = async () => {
      if (change) Object.assign(api.sessions.rows[0], change);
      else api.sessions.rows.length = 0;
      return 'too late';
    };

    await api.receive(name, 'hello');

    expect(api.asked).toHaveLength(1);
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows).toMatchObject(change ? [change] : []);
  });

  it('needs its trigger again after the conversation is closed', async () => {
    api.add(name, { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'start' });
    api.openSession(name, { status: 'closed' });

    await api.receive(name, 'something private');
    expect(api.asked).toEqual([]);

    await api.receive(name, 'start');
    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows.map(({ status }) => status)).toEqual(['closed', 'opened']);
  });

  it('is paused by the operator also after the conversation was closed', async () => {
    api.add(name);
    api.openSession(name, { status: 'closed' });
    await api.receive(name, 'hi, I am Eva', { fromMe: true });
    await api.receive(name, 'thank you');

    expect(api.asked).toEqual([]);
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });

  it('stops answering once its owner turns it off, also as fallback', async () => {
    api.add(name, { enabled: false }, { [BOTS[name].fallback]: `${name}-bot` });
    api.openSession(name);
    await api.receive(name, 'hello');

    expect(api.asked).toEqual([]);
    expect(api.sent).toEqual([]);
  });

  it('starts over with the same bot when the conversation expired', async () => {
    api.add(name, { expire: 5, triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'start' });
    api.openSession(name, { updatedAt: minutesAgo(60) });
    await api.receive(name, 'I am back');

    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows.map(({ status }) => status)).toEqual(['closed', 'opened']);
  });

  it('goes on with a conversation that has not expired', async () => {
    api.add(name, { expire: 5 });
    api.openSession(name, { updatedAt: minutesAgo(4) });
    await api.receive(name, 'hello');

    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows).toHaveLength(1);
  });

  it('leaves alone the contacts its own bot ignores', async () => {
    api.add(name, { ignoreJids: [CONTACT] });
    await api.receive(name, 'hello');
    await api.receive(name, 'hello', { remoteJid: '00000000002@s.whatsapp.net' });

    expect(api.asked).toHaveLength(1);
    expect(api.sessions.rows).toMatchObject([{ remoteJid: '00000000002@s.whatsapp.net' }]);
  });

  it('takes neither statuses nor channels for conversations', async () => {
    api.add(name);
    await api.receive(name, 'my status', { remoteJid: 'status@broadcast' });
    await api.receive(name, 'a post', { remoteJid: '1@newsletter' });

    expect(api.asked).toEqual([]);
    expect(api.sessions.rows).toEqual([]);
  });

  it('does not ask its provider about a reaction', async () => {
    api.add(name, { unknownMessage: 'I do not understand' });
    api.openSession(name);
    await api.receive(name, { reactionMessage: { text: '👍' } });

    expect(api.asked).toEqual([]);
    expect(api.sent).toEqual([]);
  });

  it('answers with its fallback when no trigger matches', async () => {
    api.add(
      name,
      { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'start' },
      { [BOTS[name].fallback]: `${name}-bot` },
    );
    await api.receive(name, 'hello');
    expect(api.sent).toEqual(['hola']);
  });
});

describe('a sticker', () => {
  it('gets the message for what is not understood from Typebot, and nothing from the others', async () => {
    for (const name of BOT_NAMES) {
      api = startBots(serverModule);
      api.add(name, { unknownMessage: 'I do not understand' });
      api.openSession(name);
      await api.receive(name, { stickerMessage: {} });

      expect(api.asked, name).toEqual([]);
      expect(api.sent, name).toEqual(name === 'typebot' ? ['I do not understand'] : []);
    }
  });

  it('of the operator pauses the bot like any other message', async () => {
    api.add('dify');
    api.openSession('dify');
    await api.receive('dify', { stickerMessage: {} }, { fromMe: true });
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });
});

it('a pause that arrives while Dify thinks keeps the conversation of Dify', async () => {
  api.add('dify');
  api.openSession('dify', { sessionId: CONTACT });
  api.provider.answer = async () => {
    api.sessions.rows[0].status = 'paused';
    return 'too late';
  };
  await api.receive('dify', 'hello');
  expect(api.sessions.rows).toMatchObject([{ status: 'paused', sessionId: 'remote-conversation' }]);
});

it('a pause stops the parts of an answer that are still to be sent', async () => {
  api.add('evolutionBot', { splitMessages: true });
  api.openSession('evolutionBot');
  api.provider.answer = async () => 'one\n\ntwo\n\nthree';
  api.waInstance.textMessage.mockImplementation(async ({ text }: any) => {
    api.sent.push(text);
    if (text === 'two') api.sessions.rows[0].status = 'paused';
  });
  await api.receive('evolutionBot', 'hello');
  expect(api.sent).toEqual(['one', 'two']);
});

describe('two integrations in one instance', () => {
  const dispatch = async (message: string, remoteJid = CONTACT) => {
    const event = api.event({ conversation: message }, { remoteJid });
    await new ChatbotController(api.db as any, {} as any).emit(event as any);
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const keyword = { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'start' };

  it('the fallback of one does not answer what the other takes', async () => {
    api.add('typebot', keyword);
    api.add('evolutionBot', { ...keyword, triggerValue: 'other' }, { botIdFallback: 'evolutionBot-bot' });

    await dispatch('start');
    await dispatch('one more thing');

    expect(api.asked.map(({ url }) => url)).toEqual([
      expect.stringContaining('/typebot/'),
      expect.stringContaining('/typebot/'),
    ]);
    expect(api.sessions.rows).toMatchObject([{ type: 'typebot' }]);
  });

  it('the fallback leaves the message to the other also when it is the first to look', async () => {
    api.add('typebot', keyword);
    api.add('evolutionBot', { ...keyword, triggerValue: 'other' }, { botIdFallback: 'evolutionBot-bot' });
    const { typebot, evolutionBot } = api.controllers;

    // Typebot does not get to the message until the fallback has finished with it.
    const emit = evolutionBot.emit.bind(evolutionBot);
    let fallback: Promise<void>;
    vi.spyOn(evolutionBot, 'emit').mockImplementation((data: any) => (fallback = emit(data)));
    const getSession = typebot.getSession.bind(typebot);
    vi.spyOn(typebot, 'getSession').mockImplementation(async (...args: any[]) => {
      await fallback;
      expect(api.asked).toEqual([]);
      return getSession(...args);
    });

    await dispatch('start');
    expect(api.asked.map(({ url }) => url)).toEqual([expect.stringContaining('/typebot/')]);
    expect(api.sessions.rows).toMatchObject([{ type: 'typebot' }]);
  });

  it('the fallback answers what nobody takes, or what the other has to ignore', async () => {
    api.add('typebot', keyword, { ignoreJids: ['00000000002@s.whatsapp.net'] });
    api.add('evolutionBot', { ...keyword, triggerValue: 'other' }, { botIdFallback: 'evolutionBot-bot' });
    await dispatch('hello');
    await dispatch('start', '00000000002@s.whatsapp.net');
    expect(api.asked.map(({ url }) => url)).toEqual([
      expect.stringContaining('/evolution'),
      expect.stringContaining('/evolution'),
    ]);
  });

  it('none answers a chat that the operator took from one of them', async () => {
    api.add('typebot', keyword);
    api.add('dify', { triggerType: 'all' });
    api.openSession('typebot', { status: 'paused' });
    await dispatch('hello');
    expect(api.asked).toEqual([]);
  });

  it('a bot of another instance never takes the conversation', async () => {
    api.add('dify', { id: 'foreign', instanceId: 'id-b' });
    api.openSession('dify', { botId: 'foreign' });
    await dispatch('hello');
    expect(api.asked).toEqual([]);
  });
});

describe('the contacts to ignore', () => {
  const lid = '700100200300400@lid';
  const from = (remoteJid: string, remoteJidAlt?: string) => ({ remoteJid, key: { remoteJidAlt } });

  describe.each(BOT_NAMES)('of %s', (name) => {
    it.each<[string, object, string[]]>([
      ['by their number, from a LID', from(lid, CONTACT), [CONTACT]],
      ['by their LID, from the number', from(CONTACT, lid), [lid]],
      ['with every contact, from a LID', from(lid), ['@s.whatsapp.net']],
    ])('are ignored %s', async (_how, event, ignoreJids) => {
      api.add(name, { ignoreJids });
      await api.receive(name, 'hello', event);
      expect(api.sent).toEqual([]);

      api.db[BOTS[name].bots].rows[0].ignoreJids = [];
      api.db[BOTS[name].settings].rows[0].ignoreJids = ignoreJids;
      await api.receive(name, 'hello', event);
      expect(api.sent).toEqual([]);
    });

    it('do not include another one who writes from a LID', async () => {
      api.add(name, { ignoreJids: [CONTACT, '@g.us'] });
      await api.receive(name, 'hello', from(lid, '2@s.whatsapp.net'));
      expect(api.sent).toEqual(['hola']);
    });
  });

  it('leave the message to the fallback of another integration, from a LID too', async () => {
    api.add('dify', {
      triggerType: 'keyword',
      triggerOperator: 'equals',
      triggerValue: 'hello',
      ignoreJids: [CONTACT],
    });
    api.add('evolutionBot');
    const event = api.event({ conversation: 'hello' }, from(lid, CONTACT)) as any;
    await Promise.all([api.controllers.dify.emit(event), api.controllers.evolutionBot.emit(event)]);
    expect(api.asked.map(({ url }) => url)).toEqual([expect.stringContaining('evolution')]);
  });

  it('of a bot created without a list are the ones of the settings, also when they change', async () => {
    api.add('evolutionBot', { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'x' });
    const [settings] = api.db.evolutionBotSetting.rows;
    settings.ignoreJids = [CONTACT];
    await api.controllers.evolutionBot.createBot(
      { instanceName: 'a' },
      { apiUrl: 'https://bot.example/evolution/2', triggerType: 'all', description: 'new', enabled: true },
    );

    await api.receive('evolutionBot', 'hello');
    expect(api.asked).toEqual([]);

    settings.ignoreJids = [];
    await api.receive('evolutionBot', 'hello');
    expect(api.asked).toHaveLength(1);
  });
});

describe('the media of a message', () => {
  // The five bots that get images: where each one sends them, and where the text goes.
  const files: Record<string, (body: any) => unknown[]> = {
    evolutionBot: (body) => (body.files ?? []).map((file: any) => file.url),
    openai: (body) => body.messages.at(-1).content.flatMap((part: any) => part.image_url?.url ?? []),
    dify: (body) => (body.files ?? []).map((file: any) => file.url),
    evoai: (body) => body.params.message.parts.flatMap((part: any) => part.file?.bytes ?? []),
    flowise: (body) => (body.uploads ?? []).map((file: any) => file.data),
  };
  const names = Object.keys(files) as BotName[];
  const difyKinds = ['chatBot', 'textGenerator', 'agent'];
  const cases = names.flatMap((name) =>
    name === 'dify' ? difyKinds.map((botType) => [name, { botType }]) : [[name, {}]],
  );
  const sentFiles = (name: BotName) => api.asked.flatMap(({ body }) => files[name](body));

  it.each(cases)('%s %o gets no address from a text that looks like an image', async (name: any, bot: any) => {
    const get = vi.spyOn(axios, 'get');
    api.add(name, bot);
    api.openSession(name);
    await api.receive(name, 'imageMessage|https://other.example/file|look');

    expect(api.asked).toHaveLength(1);
    expect(sentFiles(name)).toEqual([]);
    expect(JSON.stringify(api.asked[0].body)).toContain('imageMessage|https://other.example/file|look');
    expect(get).not.toHaveBeenCalled();
  });

  it.each(cases)('%s %o gets the image and its caption', async (name: any, bot: any) => {
    api.add(name, bot);
    api.openSession(name);
    await api.receive(name, { imageMessage: { caption: 'my photo' }, base64: 'cGhvdG8=' });

    expect(sentFiles(name)).toEqual(['cGhvdG8=']);
    expect(JSON.stringify(api.asked[0].body)).toContain('my photo');
  });

  it.each(cases)('%s %o gets the photo that came before the text', async (name: any, bot: any) => {
    vi.useFakeTimers();
    api.add(name, { ...bot, debounceTime: 2 });
    api.openSession(name);
    await api.receive(name, { imageMessage: {}, base64: 'cGhvdG8=' });
    await api.receive(name, 'what is this?');
    await vi.advanceTimersByTimeAsync(3000);

    expect(api.asked).toHaveLength(1);
    expect(sentFiles(name)).toEqual(['cGhvdG8=']);
    expect(JSON.stringify(api.asked[0].body)).toContain('what is this?');

    await api.receive(name, 'and now?');
    await vi.advanceTimersByTimeAsync(3000);
    expect(sentFiles(name)).toHaveLength(1);
  });

  it.each(cases.filter(([name]) => name !== 'evoai'))(
    '%s %o gets the id of an image that is not stored, and only an id',
    async (name: any, bot: any) => {
      api.add(name, bot);
      api.openSession(name);
      await api.receive(name, { imageMessage: {} }, { key: { id: '3EB0C767D26A' } });
      await api.receive(name, { imageMessage: {} }, { key: { id: 'wamid.HBgLMTIz/+4==' } });
      await api.receive(name, { imageMessage: {} }, { key: { id: 'https://other.example/file' } });

      expect(api.asked).toHaveLength(3);
      expect(sentFiles(name)).toEqual(['3EB0C767D26A', 'wamid.HBgLMTIz/+4==']);
    },
  );

  it('is transcribed when it is an audio, not when a text says so', async () => {
    const hear = vi.spyOn(api.controllers.openai.openaiService, 'speechToText').mockResolvedValue('good morning');
    for (const name of BOT_NAMES) {
      api.add(name);
      api.openSession(name, { remoteJid: `${name}@s.whatsapp.net` });
      await api.receive(name, 'audioMessage|x', { remoteJid: `${name}@s.whatsapp.net` });
      expect(hear, name).not.toHaveBeenCalled();
      expect(JSON.stringify(api.asked.at(-1)!.body), name).toContain('audioMessage|x');

      await api.receive(name, { audioMessage: {} }, { remoteJid: `${name}@s.whatsapp.net` });
      expect(JSON.stringify(api.asked.at(-1)!.body), name).toContain('good morning');
      // The account itself, which has the proxy to download it.
      expect(hear.mock.calls[0][1], name).toBe(api.waInstance);
      hear.mockClear();
    }
  });
});

it.each([
  ['the call fails', {}, new Error('Incorrect API key provided: sk-12**89')],
  ['the bot has no model', { model: null }, undefined],
])('OpenAI writes nothing to the contact when %s', async (_case, bot, error) => {
  api.add('openai', bot);
  if (error) api.provider.answer = async () => Promise.reject(error);
  await api.receive('openai', 'hello');
  expect(api.sent).toEqual([]);

  Object.assign(api.db.openaiBot.rows[0], { model: 'm' });
  api.provider.answer = async () => 'hola';
  await api.receive('openai', 'hello again');
  expect(api.sent).toEqual(['hola']);
});

it('OpenAI writes nothing to the contact when the run of the assistant fails', async () => {
  const threads = {
    create: async () => ({ id: 'thread_1' }),
    messages: { create: vi.fn() },
    runs: { create: async () => ({ id: 'run_1' }), retrieve: async () => ({ status: 'failed' }) },
  };
  api.controllers.openai.openaiService.initClient = function () {
    this.client = { beta: { threads } };
  };
  api.add('openai', { botType: 'assistant', assistantId: 'x' });
  await api.receive('openai', 'hello');

  expect(threads.messages.create).toHaveBeenCalledTimes(1);
  expect(api.sent).toEqual([]);
  expect(api.sessions.rows).toMatchObject([{ status: 'opened', sessionId: 'thread_1' }]);
});

describe.each(BOT_NAMES)('the trigger of %s', (name: BotName) => {
  const other: Record<string, object> = {
    openai: { botType: 'chatCompletion', model: 'other', maxTokens: 1, openaiCredsId: 'creds' },
    dify: { apiUrl: 'https://bot.example/dify/2', apiKey: 'k2', botType: 'chatBot' },
    evoai: { agentUrl: 'https://bot.example/evoai/2', apiKey: 'k2' },
    typebot: { url: 'https://bot.example/typebot/2', typebot: 'other' },
    n8n: { webhookUrl: 'https://bot.example/n8n/2' },
  };
  const bot = (triggerValue: string) => ({
    ...(other[name] ?? { apiUrl: `https://bot.example/${name === 'evolutionBot' ? 'evolution' : name}/2` }),
    triggerType: 'keyword',
    triggerOperator: 'regex',
    triggerValue,
  });

  it.each([
    ['cannot be read', '(price'],
    ['is too long', 'a'.repeat(501)],
  ])('is refused with its reason when the pattern %s', async (_case, pattern) => {
    api.add(name, { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'x' });
    const { controllers, db } = api;
    const refused = { status: 400, message: [expect.stringContaining('regular expression')] };

    await expect(controllers[name].createBot({ instanceName: 'a' }, bot(pattern))).rejects.toMatchObject(refused);
    await expect(controllers[name].updateBot({ instanceName: 'a' }, `${name}-bot`, bot(pattern))).rejects.toMatchObject(
      refused,
    );
    expect(db[BOTS[name].bots].rows).toMatchObject([{ triggerValue: 'x' }]);
  });

  it('is saved and works when the pattern is right', async () => {
    api.add(name, { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'x' });
    await api.controllers[name].createBot({ instanceName: 'a' }, { ...bot('^pri(c|z)e'), enabled: true });
    await api.receive(name, 'price?');
    expect(api.asked).toHaveLength(1);
  });
});

describe('two automatic answers in one chat', () => {
  const limit = (MAX_REPLIES_PER_HOUR: number) => {
    const get = configService.get.bind(configService);
    vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
      key === 'CHATBOT' ? { MAX_REPLIES_PER_HOUR } : get(key)) as any);
  };
  const times = async (count: number, options = {}) => {
    for (let i = 0; i < count; i++) await api.receive('dify', 'I am away', options);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    api.add('dify');
  });

  it('end at the limit of the hour, with one notice, and go on after it', async () => {
    limit(5);
    await times(8, { remoteJid: '00000001234@s.whatsapp.net' });
    expect(api.asked).toHaveLength(5);

    const notices = vi
      .mocked(console.log)
      .mock.calls.map((args) => args.join(' '))
      .filter((line) => line.includes('CHATBOT_MAX'));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('1234');
    expect(notices[0]).not.toContain('00000001234');

    await times(1, { remoteJid: '00000005678@s.whatsapp.net' });
    expect(api.asked).toHaveLength(6);

    await vi.advanceTimersByTimeAsync(3600_000);
    await times(1, { remoteJid: '00000001234@s.whatsapp.net' });
    expect(api.asked).toHaveLength(7);
  });

  it('do not count the messages that come during a pause', async () => {
    limit(2);
    api.openSession('dify', { status: 'paused' });
    await times(5);
    api.sessions.rows[0].status = 'opened';
    await times(1);
    expect(api.asked).toHaveLength(1);
  });

  it('do not keep a person from ending the conversation', async () => {
    limit(1);
    await times(2);
    await api.receive('dify', 'bye');
    expect(api.asked).toHaveLength(1);
    expect(api.sessions.rows).not.toMatchObject([{ status: 'opened' }]);
  });

  it('do not end when the limit is off', async () => {
    limit(0);
    await times(150);
    expect(api.asked).toHaveLength(150);
  });

  it('never touch a long conversation of a person with the limit of the installation', async () => {
    expect(configService.get<any>('CHATBOT' as any).MAX_REPLIES_PER_HOUR).toBe(100);
    await times(60);
    expect(api.asked).toHaveLength(60);
  });

  it('count each person of a group apart', async () => {
    limit(3);
    const group = '1-2@g.us';
    await times(4, { remoteJid: group, key: { participant: '1@s.whatsapp.net' } });
    await times(2, { remoteJid: group, key: { participant: '2@s.whatsapp.net' } });
    expect(api.asked).toHaveLength(5);
  });
});

it.each(BOT_NAMES.filter((name) => name !== 'openai'))(
  '%s gets the token of the instance unless it is turned off',
  async (name) => {
    api.add(name);
    await api.receive(name, 'hello');
    expect(JSON.stringify(api.asked)).toContain('"apiKey":"token-of-a"');

    const get = configService.get.bind(configService);
    vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
      key === 'CHATBOT' ? { ...get<any>('CHATBOT' as any), SEND_INSTANCE_TOKEN: false } : get(key)) as any);
    api.asked.length = 0;
    api.sessions.rows.length = 0;
    await api.receive(name, 'hello');
    expect(api.asked).toHaveLength(1);
    expect(JSON.stringify(api.asked)).toContain('"instanceName":"a"');
    expect(JSON.stringify(api.asked)).not.toContain('token-of-a');
  },
);

describe('a Typebot flow started from the API', () => {
  const start = (data = {}) =>
    api.controllers.typebot.startBot(
      { instanceName: 'a' },
      { url: 'https://bot.example/typebot', typebot: 'flow', remoteJid: CONTACT, ...data },
    );

  beforeEach(() => {
    api.controllers.typebot.integrationEnabled = true;
  });

  it('reaches the contact without a session, and touches none', async () => {
    api.openSession('typebot', { remoteJid: '00000000002@s.whatsapp.net' });
    await start({ startSession: false });

    expect(api.sent).toEqual(['hola']);
    expect(api.waInstance.textMessage.mock.calls[0][0]).toMatchObject({ number: '00000000001' });
    expect(api.sessions.rows).toMatchObject([{ remoteJid: '00000000002@s.whatsapp.net', status: 'opened' }]);
  });

  it('ends without a session when the flow asks nothing', async () => {
    api.openSession('typebot', { remoteJid: '00000000002@s.whatsapp.net' });
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { ...(BOTS.typebot.says('one') as any), input: undefined } });
    await start();

    expect(api.sent).toEqual(['one']);
    expect(api.sessions.rows).toMatchObject([{ remoteJid: '00000000002@s.whatsapp.net', status: 'opened' }]);
  });

  it('works in an instance that has no Typebot settings yet', async () => {
    await start({ startSession: true });

    expect(api.sent).toEqual(['hola']);
    expect(api.db.typebotSetting.rows).toHaveLength(1);
    expect(api.sessions.rows).toMatchObject([{ remoteJid: CONTACT, status: 'opened' }]);
  });
});

it('two instances can save the same OpenAI credentials, and one instance only once', async () => {
  const { openai } = api.controllers;
  openai.integrationEnabled = true;
  const creds = { name: 'main', apiKey: 'shared-key' };

  await openai.createOpenaiCreds({ instanceName: 'b' }, creds);
  await openai.createOpenaiCreds({ instanceName: 'a' }, { ...creds, name: 'second' });
  await expect(openai.createOpenaiCreds({ instanceName: 'a' }, { ...creds, name: 'third' })).rejects.toMatchObject({
    message: [expect.stringContaining('already registered')],
  });
  expect(api.db.openaiCreds.rows.filter((row: any) => row.apiKey === 'shared-key')).toHaveLength(2);
});

it('Typebot does not say that it did not understand once the owner pauses', async () => {
  api.add('typebot', { unknownMessage: 'I do not understand' });
  api.openSession('typebot');
  api.waInstance.isPaced = async () => {
    api.sessions.rows[0].status = 'paused';
    return true;
  };
  await api.receive('typebot', { stickerMessage: {} });
  expect(api.sent).toEqual([]);
});

describe('several bots for one chat', () => {
  const dispatch = async (...texts: string[]) => {
    const dispatcher = new ChatbotController(api.db as any, {} as any);
    for (const text of texts) await dispatcher.emit(api.event({ conversation: text }, { remoteJid: chat }) as any);
  };
  let chat = CONTACT;
  afterEach(() => void (chat = CONTACT));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const never = { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'never' };

  it('only one of them answers when both take everything', async () => {
    for (const name of ['typebot', 'dify', 'n8n'] as BotName[]) api.add(name);
    await dispatch('hello');
    await settle();
    expect(api.asked).toHaveLength(1);

    await dispatch('and more');
    await settle();
    expect(api.asked).toHaveLength(2);
    expect(api.sessions.rows).toHaveLength(1);
  });

  it('only one of them answers when both are fallbacks', async () => {
    api.add('dify', never, { difyIdFallback: 'dify-bot' });
    api.add('n8n', never, { n8nIdFallback: 'n8n-bot' });
    await dispatch('hello');
    await settle();
    expect(api.asked).toHaveLength(1);
  });

  it('only one of them answers when messages are grouped, and the next one is answered too', async () => {
    vi.useFakeTimers();
    api.add('dify', { debounceTime: 2 });
    api.add('n8n', { debounceTime: 1 });
    await dispatch('hello');
    await vi.advanceTimersByTimeAsync(500);
    await dispatch('and more');
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.asked).toHaveLength(1);
    expect(JSON.stringify(api.asked[0].body)).toMatch(/hello.*and more/);

    api.sessions.rows.length = 0;
    await dispatch('later');
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.asked).toHaveLength(2);
  });

  const start = { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'start' };

  it('the message after the trigger is for the same bot while it waits for more', async () => {
    vi.useFakeTimers();
    api.add('n8n', { ...start, debounceTime: 10 });
    api.add('dify', never, { difyIdFallback: 'dify-bot' });
    await dispatch('start');
    await vi.advanceTimersByTimeAsync(1000);
    await dispatch('the price, please');
    await vi.advanceTimersByTimeAsync(20_000);

    expect(api.asked).toHaveLength(1);
    expect(api.asked[0].url).toContain('/n8n');
    expect(JSON.stringify(api.asked[0].body)).toMatch(/start.*the price, please/);
  });

  describe('with a bot that takes everything in the same integration', () => {
    const inTurns = async (texts: string[], gap: number) => {
      const all = [];
      for (const text of texts) {
        all.push(api.receive('n8n', text));
        if (gap) await vi.advanceTimersByTimeAsync(gap);
      }
      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.all(all);
    };
    const bots = () => [...new Set(api.sessions.rows.map(({ botId }: any) => botId))];

    it.each([
      ['only the one of the trigger waits', 5, 0],
      ['both wait', 5, 5],
    ])('the message after the trigger is for the same bot: %s', async (_name, word, all) => {
      vi.useFakeTimers();
      api.add('n8n', { debounceTime: all });
      api.add('n8n', { ...start, id: 'word', debounceTime: word });
      await inTurns(['start', 'the blue one'], 1000);
      expect(bots()).toEqual(['word']);
      expect(api.asked.map(({ body }) => body.chatInput)).toEqual(['start\nthe blue one']);
    });

    it.each([0, 20])('the message after the trigger is for the same bot while it starts: %i ms later', async (gap) => {
      vi.useFakeTimers();
      api.add('n8n');
      api.add('n8n', { ...start, id: 'word' });
      const { create } = api.sessions;
      api.sessions.create = vi.fn(async (query: any) => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return create(query);
      });
      await inTurns(['start', 'the blue one'], gap);
      expect(bots()).toEqual(['word']);
      expect(api.asked.map(({ body }) => body.chatInput).sort()).toEqual(['start', 'the blue one']);
    });

    it.each([0, 20, 1000])('also after a conversation that expired: %i ms later', async (gap) => {
      vi.useFakeTimers();
      api.add('n8n', { ...never, id: 'old', expire: 5 });
      api.add('n8n');
      api.add('n8n', { ...start, id: 'word', debounceTime: gap === 1000 ? 5 : 0 });
      api.openSession('n8n', { botId: 'old', updatedAt: minutesAgo(60) });
      const { create } = api.sessions;
      api.sessions.create = vi.fn(async (query: any) => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return create(query);
      });
      await inTurns(['start', 'the blue one'], gap);
      expect(bots()).toEqual(['old', 'word']);
      expect(api.sessions.rows[0].status).toBe('closed');
      expect(api.asked.map(({ body }) => body.chatInput).join()).toMatch(/start.*the blue one|the blue one.*start/s);
    });

    it('the message whose bot is still being looked for is for the one that starts meanwhile', async () => {
      vi.useFakeTimers();
      api.add('n8n');
      api.add('n8n', { ...start, id: 'word' });
      const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      vi.spyOn(serverModule.difyController, 'takes').mockImplementation(() => later(50).then(() => false));
      const { create } = api.sessions;
      api.sessions.create = vi.fn((query: any) => later(100).then(() => create(query)));
      await inTurns(['the blue one', 'start'], 20);
      expect(bots()).toEqual(['word']);
      expect(api.asked.map(({ body }) => body.chatInput).sort()).toEqual(['start', 'the blue one']);
    });

    it.each([0, 5])('the bot that starts over keeps the trigger of another one: waiting %i s', async (debounceTime) => {
      vi.useFakeTimers();
      api.add('n8n', { ...start, id: 'old', expire: 5, debounceTime });
      api.add('n8n', { ...start, id: 'price', triggerValue: 'price' });
      api.openSession('n8n', { botId: 'old', updatedAt: minutesAgo(60) });
      for (const name of ['create', 'update', 'updateMany'] as const) {
        const write = api.sessions[name] as any;
        api.sessions[name] = vi.fn(async (query: any) => {
          await new Promise((resolve) => setTimeout(resolve, 300));
          return write(query);
        }) as any;
      }
      await inTurns(['start', 'price'], 100);
      expect(bots()).toEqual(['old']);
      expect(api.asked.map(({ body }) => body.chatInput).join('\n')).toBe('start\nprice');
    });

    it('the trigger that comes second does not open another conversation', async () => {
      vi.useFakeTimers();
      api.add('n8n', { debounceTime: 5 });
      api.add('n8n', { ...start, id: 'word' });
      await inTurns(['hello', 'start'], 1000);
      expect(bots()).toEqual(['n8n-bot']);
    });
  });

  it('the message after the contact ended the conversation needs its trigger, also while the bot thinks', async () => {
    chat = '00000000004@s.whatsapp.net';
    api.add('n8n', { ...start, keywordFinish: 'bye' });
    let free = (_text: string) => {};
    api.provider.answer = () => new Promise((resolve) => (free = resolve));
    await dispatch('start');
    await settle();
    await dispatch('bye');
    await settle();
    await dispatch('thank you');
    await settle();
    free('late');
    await settle();
    expect(api.asked).toHaveLength(1);
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows).toMatchObject([{ status: 'closed' }]);
  });

  it('a slow one does not answer the message that another has already answered', async () => {
    api.add('n8n', { ...start });
    api.add('dify');
    const { dify, n8n } = api.controllers;
    const find = dify.findBotTrigger.bind(dify);
    vi.spyOn(dify, 'findBotTrigger').mockImplementation(async (...args: any[]) => {
      await settle();
      return find(...args);
    });
    vi.spyOn(n8n, 'processBot').mockResolvedValue(undefined);
    await dispatch('start');
    await settle();
    await settle();
    expect(n8n.processBot).toHaveBeenCalledTimes(1);
    expect(api.asked).toEqual([]);
  });

  it('a slow one does not answer either once the conversation of the other is over and the chat is free', async () => {
    api.add('n8n', start);
    api.add('dify', start);
    const { dify, n8n } = api.controllers;
    let found = () => {};
    const looking = new Promise<void>((resolve) => (found = resolve));
    const find = dify.findBotTrigger.bind(dify);
    const slow = vi.spyOn(dify, 'findBotTrigger').mockImplementationOnce(async (...args: any[]) => {
      await looking;
      return find(...args);
    });
    await dispatch('start');
    await settle();
    await n8n.changeStatus({ instanceName: 'a' }, { remoteJid: CONTACT, status: 'closed' });
    expect(api.sent).toEqual(['hola']);
    expect(slow).toHaveBeenCalledTimes(1);

    found();
    await settle();
    expect(api.asked.map(({ url }) => url)).toEqual([expect.stringContaining('/n8n')]);
    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows).toMatchObject([{ type: 'n8n', status: 'closed' }]);
  });

  it.each([
    ['is for the same bot while it transcribes or thinks', false, 2],
    ['needs its trigger when the owner ended it meanwhile', true, 1],
  ])('the message after the trigger %s', async (_case, ends, answers) => {
    api.add('n8n', { ...start });
    let free = () => {};
    const transcribing = new Promise<void>((resolve) => (free = resolve));
    const { n8n } = api.controllers;
    const real = n8n.processBot.bind(n8n);
    vi.spyOn(n8n, 'processBot').mockImplementationOnce(async (...args: any[]) => {
      await transcribing;
      return real(...args);
    });
    await dispatch('start');
    await settle();
    if (ends) await n8n.changeStatus({ instanceName: 'a' }, { remoteJid: CONTACT, status: 'closed' });
    await dispatch('the price, please');
    await settle();
    free();
    await settle();
    expect(api.asked).toHaveLength(answers);
  });

  it('a provider that never answers does not keep the chat from the others for ever', async () => {
    vi.useFakeTimers();
    api.add('typebot', { ...start });
    api.add('dify', never, { difyIdFallback: 'dify-bot' });
    vi.spyOn(api.controllers.typebot, 'processBot').mockReturnValue(new Promise(() => {}));
    chat = '00000000003@s.whatsapp.net';
    await dispatch('start');
    await vi.advanceTimersByTimeAsync(1000);
    api.controllers.typebot.integrationEnabled = false;
    await dispatch('hello');
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await dispatch('hello');
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.sent).toEqual(['hola']);
  });

  it.each([
    ['its bot is off', () => (api.db.typebot.rows[0].enabled = false)],
    ['its integration is off', () => (api.controllers.typebot.integrationEnabled = false)],
  ])('an open conversation does not silence the others when %s', async (_case, turnOff) => {
    api.add('typebot');
    api.add('dify');
    api.openSession('typebot');
    turnOff();
    await dispatch('hello');
    await settle();
    expect(api.asked).toHaveLength(1);
    expect(api.sent).toEqual(['hola']);
  });

  it('a paused chat whose bot is off starts no other bot with a message of the owner', async () => {
    api.add('dify', { enabled: false, stopBotFromMe: false, listeningFromMe: true });
    api.add('dify', { id: 'second', listeningFromMe: true, stopBotFromMe: false });
    api.openSession('dify', { status: 'paused' });
    await api.receive('dify', 'I am Eva', { fromMe: true });
    expect(api.asked).toEqual([]);
  });

  it('a stored pattern that cannot be read does not silence the fallback of another integration', async () => {
    api.add('typebot', { triggerType: 'keyword', triggerOperator: 'regex', triggerValue: '(price' });
    api.add('dify', never, { difyIdFallback: 'dify-bot' });
    await dispatch('hello');
    await settle();
    expect(api.sent).toEqual(['hola']);
  });

  it('the pause reaches every open conversation with the contact', async () => {
    api.add('dify');
    api.openSession('dify', { id: 'one' });
    api.openSession('dify', { id: 'two', createdAt: new Date() });
    await api.receive('dify', 'I am Eva', { fromMe: true });
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }, { status: 'paused' }]);
  });
});

it.each(['evolutionBot', 'openai', 'dify', 'evoai', 'flowise'] as BotName[])(
  '%s gets every text that comes with a photo',
  async (name) => {
    vi.useFakeTimers();
    api.add(name, { debounceTime: 2 });
    api.openSession(name);
    await api.receive(name, 'good morning');
    await api.receive(name, { imageMessage: { caption: 'red | blue' }, base64: 'cGhvdG8=' });
    await api.receive(name, 'which one?');
    await vi.advanceTimersByTimeAsync(3000);

    const body = JSON.stringify(api.asked[0].body);
    for (const text of ['good morning', 'red | blue', 'which one?']) expect(body).toContain(text);
    expect(body).not.toContain('imageMessage|');
  },
);

//@17
describe('a Typebot flow that starts', () => {
  const says = BOTS.typebot.says('late') as any;

  it.each([
    ['goes on', says],
    ['asks nothing', { ...says, sessionId: undefined, input: undefined }],
  ])('sends nothing when the owner writes meanwhile and the flow %s', async (_case, data) => {
    api.add('typebot');
    vi.mocked(axios.post).mockImplementationOnce(async () => {
      await api.receive('typebot', 'I am Eva', { fromMe: true });
      return { data };
    });
    await api.receive('typebot', 'hello');
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });

  it('leaves no conversation when it fails', async () => {
    api.add('typebot');
    vi.mocked(axios.post).mockRejectedValueOnce(new Error('down'));
    await api.receive('typebot', 'hello');
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows).toEqual([]);

    await api.receive('typebot', 'hello');
    expect(api.sent).toEqual(['hola']);
  });

  it('gets the message that comes meanwhile in the same conversation', async () => {
    vi.useFakeTimers();
    api.add('typebot');
    api.provider.answer = () => new Promise((resolve) => setTimeout(() => resolve('hola'), 1200));
    const first = api.receive('typebot', 'hello');
    await vi.advanceTimersByTimeAsync(100);
    const second = api.receive('typebot', 'and more');
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([first, second]);

    expect(api.sessions.rows).toMatchObject([{ status: 'opened', sessionId: expect.stringMatching(/-remote$/) }]);
    const starts = api.asked.filter(({ url }) => /startChat/.test(url));
    expect(starts).toHaveLength(1);
    expect(JSON.stringify(api.asked.at(-1)!.body)).toContain('and more');
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    'answers nothing to a message that waits when it is ended (keepOpen %s, stopReply %s)',
    async (keepOpen, stopReply) => {
      vi.useFakeTimers();
      api.add('typebot', {}, { keepOpen });
      api.provider.answer = () => new Promise((resolve) => setTimeout(() => resolve('late'), 1200));
      const first = api.receive('typebot', 'hello');
      await vi.advanceTimersByTimeAsync(100);
      const second = api.receive('typebot', 'and more');
      await vi.advanceTimersByTimeAsync(100);
      await api.controllers.typebot.changeStatus(
        { instanceName: 'a' },
        { remoteJid: CONTACT, status: 'closed', stopReply },
      );
      await vi.advanceTimersByTimeAsync(40_000);
      await Promise.all([first, second]);

      expect(api.asked).toHaveLength(1);
      // The one that was on its way is the last one, unless it is also stopped.
      expect(api.sent).toEqual(stopReply ? [] : ['late']);
    },
  );

  it('is started again by the message that waits when it fails', async () => {
    vi.useFakeTimers();
    api.add('typebot');
    vi.mocked(axios.post).mockImplementationOnce(
      () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('down')), 1200)),
    );
    const first = api.receive('typebot', 'hello');
    await vi.advanceTimersByTimeAsync(100);
    const second = api.receive('typebot', 'and more');
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([first, second]);
    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows).toHaveLength(1);
  });

  it('is started again when the server stopped in the middle', async () => {
    api.add('typebot');
    api.openSession('typebot', { sessionId: '1-' });
    await api.receive('typebot', 'hello');
    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows).toMatchObject([{ sessionId: expect.stringMatching(/-remote$/) }]);
  });
});

describe('a change of status asked through the API', () => {
  const change = (name: BotName, status: string, more = {}) =>
    api.controllers[name].changeStatus({ instanceName: 'a' }, { remoteJid: CONTACT, status, ...more });
  const each = BOT_NAMES.flatMap((name) => ['paused', 'closed', 'delete'].map((status) => [name, status] as const));

  it.each(each)('%s sends the answer it was preparing when the status is %s, and no other', async (name, status) => {
    api.add(name, { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'start' });
    api.openSession(name);
    api.provider.answer = async () => {
      await change(name, status);
      return 'a colleague will answer you';
    };
    await api.receive(name, 'I want a person');
    expect(api.sent).toEqual(['a colleague will answer you']);

    await api.receive(name, 'thank you');
    expect(api.asked).toHaveLength(1);
    expect(api.sent).toHaveLength(1);
    expect(api.sessions.rows).toMatchObject(status === 'delete' ? [] : [{ status }]);
  });

  it.each(BOT_NAMES)('%s sends it also in the first message of a conversation', async (name) => {
    api.add(name);
    api.provider.answer = async () => {
      await change(name, 'paused');
      return 'a colleague will answer you';
    };
    await api.receive(name, 'I want a person');
    await api.receive(name, 'thank you');
    expect(api.sent).toEqual(['a colleague will answer you']);
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });

  it.each(each)('%s does not send it when the status is %s and the request says so', async (name, status) => {
    api.add(name);
    api.openSession(name);
    api.provider.answer = async () => {
      await change(name, status, { stopReply: true });
      return 'too late';
    };
    await api.receive(name, 'hello');
    expect(api.sent).toEqual([]);
  });

  it.each(each)(
    '%s does not send it when the status is %s and the owner writes from the phone',
    async (name, status) => {
      api.add(name);
      api.openSession(name);
      api.provider.answer = async () => {
        await change(name, status);
        await api.receive(name, 'hi, I am Eva', { fromMe: true });
        return 'too late';
      };
      await api.receive(name, 'hello');
      expect(api.sent).toEqual([]);
    },
  );

  it.each(BOT_NAMES)(
    '%s does not send it once the owner writes, also when that does not pause the bot',
    async (name) => {
      api.add(name, { stopBotFromMe: false });
      api.openSession(name);
      api.provider.answer = async () => {
        await change(name, 'paused');
        await api.receive(name, 'hi, I am Eva', { fromMe: true });
        return 'too late';
      };
      await api.receive(name, 'hello');
      expect(api.sent).toEqual([]);
    },
  );

  it.each(each)(
    '%s drops the first messages it was grouping when the status is %s and the request says so',
    async (name, status) => {
      vi.useFakeTimers();
      api.add(name, { debounceTime: 5 });
      await api.receive(name, 'hello');
      // Whichever integration gets the request.
      api.controllers.dify.integrationEnabled = true;
      await change('dify', status, { stopReply: true });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.asked).toEqual([]);
      expect(api.sessions.rows).toEqual([]);
    },
  );

  it('does not outlive the pause that asked for it', async () => {
    api.add('dify');
    api.openSession('dify');
    api.provider.answer = async () => {
      await change('dify', 'paused');
      await change('dify', 'opened');
      await api.receive('dify', 'bye');
      return 'too late';
    };
    await api.receive('dify', 'hello');
    expect(api.sent).toEqual([]);
  });

  it('keeps the pause when the flow of Typebot ends in that answer', async () => {
    api.add('typebot');
    api.openSession('typebot');
    vi.mocked(axios.post).mockImplementationOnce(async () => {
      await change('typebot', 'paused');
      return { data: { ...(BOTS.typebot.says('goodbye') as any), input: undefined } };
    });
    await api.receive('typebot', 'hello');
    expect(api.sent).toEqual(['goodbye']);
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });

  it('resumes the paused conversations, not the ones that ended', async () => {
    api.add('openai');
    api.openSession('openai', { id: 'old', status: 'closed' });
    api.openSession('openai', { id: 'now', status: 'paused', createdAt: new Date() });
    await change('openai', 'opened');
    expect(api.sessions.rows.map(({ id, status }) => [id, status])).toEqual([
      ['old', 'closed'],
      ['now', 'opened'],
    ]);
  });
});

it('a Typebot flow is not started from the API with a bot that is off', async () => {
  api.add('typebot', { enabled: false });
  api.openSession('typebot');
  await expect(
    api.controllers.typebot.startBot(
      { instanceName: 'a' },
      { url: 'https://bot.example/typebot', typebot: 'flow', remoteJid: CONTACT, startSession: true },
    ),
  ).rejects.toMatchObject({ status: 400, message: [expect.stringMatching(/Turn it on.*keyword/)] });
  expect(api.asked).toEqual([]);
  expect(api.sessions.rows).toMatchObject([{ status: 'opened' }]);
});

describe('a Typebot flow started again from the API', () => {
  const start = () =>
    api.controllers.typebot.startBot(
      { instanceName: 'a' },
      { url: 'https://bot.example/typebot', typebot: 'flow', remoteJid: CONTACT, startSession: true },
    );

  it('stops the one that was still sending its messages', async () => {
    api.add('typebot');
    const [message] = (BOTS.typebot.says('one') as any).messages;
    const two = { ...message, content: { richText: [{ children: [{ text: 'two' }] }] } };
    vi.mocked(axios.post).mockResolvedValueOnce({
      data: { ...(BOTS.typebot.says('one') as any), messages: [message, two] },
    });
    let again: Promise<void> | undefined;
    api.waInstance.textMessage.mockImplementation(async ({ text }: any) => {
      api.sent.push(text);
      if (!again) await (again = start());
    });
    await start();
    expect(api.sent).toEqual(['one', 'hola']);
  });

  it('uses the bot that is on when another one with the same flow is off', async () => {
    api.add('typebot', { id: 'old', enabled: false });
    api.add('typebot');
    await start();
    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows).toMatchObject([{ botId: 'typebot-bot' }]);
  });
});

describe('a bot that takes everything', () => {
  const dispatch = async (text: string, options = {}) => {
    await new ChatbotController(api.db as any, {} as any).emit(api.event({ conversation: text }, options) as any);
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const promo = { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'promo' };
  const urls = () => api.asked.map(({ url }) => url.split('/')[3]);

  it.each(['all', 'none'])(
    '(%s) leaves to another integration the message of its keyword, and only that one',
    async (triggerType) => {
      api.add('evolutionBot', { triggerType });
      api.add('typebot', promo);
      await dispatch('promo');
      await settle();
      expect(urls()).toEqual(['typebot']);

      await dispatch('hello', { remoteJid: '00000000002@s.whatsapp.net' });
      await settle();
      expect(urls()).toEqual(['typebot', 'evolution']);
    },
  );

  it('keeps the conversation that it has open, or that it is waiting for', async () => {
    vi.useFakeTimers();
    api.add('evolutionBot', { debounceTime: 2 });
    api.add('typebot', promo);
    await dispatch('hello');
    await vi.advanceTimersByTimeAsync(500);
    await dispatch('promo');
    await vi.advanceTimersByTimeAsync(5000);
    expect(urls()).toEqual(['evolution']);
    expect(JSON.stringify(api.asked[0].body)).toMatch(/hello.*promo/);

    await dispatch('promo');
    await vi.advanceTimersByTimeAsync(5000);
    expect(urls()).toEqual(['evolution', 'evolution']);
  });

  it('answers what it left to another one when it got the chat meanwhile', async () => {
    api.add('evolutionBot');
    api.add('typebot', promo);
    api.provider.answer = () => new Promise((resolve) => setTimeout(() => resolve('hola'), 20));
    await dispatch('hello');
    await dispatch('promo');
    await settle();
    await settle();
    expect(api.asked).toHaveLength(2);
    expect(new Set(urls()).size).toBe(1);
  });

  it('is not left a sticker that it cannot read', async () => {
    api.add('dify');
    api.add('typebot', { ...promo, unknownMessage: 'I do not understand' }, { typebotIdFallback: 'typebot-bot' });
    const event = api.event({ stickerMessage: {} });
    await new ChatbotController(api.db as any, {} as any).emit(event as any);
    await settle();
    expect(urls()).toEqual(['typebot']);
  });

  it('answers the owner when the bot of the keyword does not listen to them', async () => {
    api.add('evolutionBot', { listeningFromMe: true, stopBotFromMe: false });
    api.add('typebot', promo);
    await dispatch('promo', { fromMe: true });
    await settle();
    expect(urls()).toEqual(['evolution']);
  });
});

describe('a chat whose conversation ended while its bot was still thinking', () => {
  const dispatch = async (text: string) => {
    await new ChatbotController(api.db as any, {} as any).emit(api.event({ conversation: text }) as any);
    await new Promise((resolve) => setTimeout(resolve, 30));
  };
  const keyword = (triggerValue: string) => ({ triggerType: 'keyword', triggerOperator: 'equals', triggerValue });
  const askedTypebot = () => api.asked.filter(({ url }) => url.includes('/typebot/'));

  beforeEach(() => {
    api.add('n8n', keyword('start'), { keepOpen: false });
    api.add('typebot', keyword('menu'));
    api.provider.answer = async () => (api.asked.at(-1)!.url.includes('/n8n') ? new Promise(() => {}) : 'hola');
  });

  it.each([
    ['its closing word', () => dispatch('bye')],
    [
      'the status closed',
      () => api.controllers.n8n.changeStatus({ instanceName: 'a' }, { remoteJid: CONTACT, status: 'closed' }),
    ],
    [
      'the status delete',
      () => api.controllers.n8n.changeStatus({ instanceName: 'a' }, { remoteJid: CONTACT, status: 'delete' }),
    ],
  ])('is free for the next bot after %s', async (_how, end) => {
    await dispatch('start');
    await end();
    await dispatch('menu');
    expect(askedTypebot()).toHaveLength(1);
    expect(api.sent).toEqual(['hola']);
  });

  it('is free for the flow that is started from the API', async () => {
    await dispatch('start');
    await api.controllers.typebot.startBot(
      { instanceName: 'a' },
      { url: 'https://bot.example/typebot', typebot: 'flow', remoteJid: CONTACT, startSession: true },
    );
    await dispatch('my answer');
    expect(askedTypebot()).toHaveLength(2);
    expect(JSON.stringify(askedTypebot()[1].body)).toContain('my answer');
  });
});

it('a bot that waits for more messages leaves the chat to the flow started from the API meanwhile', async () => {
  vi.useFakeTimers();
  api.add('dify', { debounceTime: 5 });
  api.add('typebot', { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'never' });
  await api.receive('dify', 'hello');
  const started = api.controllers.typebot.startBot(
    { instanceName: 'a' },
    { url: 'https://bot.example/typebot', typebot: 'flow', remoteJid: CONTACT, startSession: true },
  );
  await vi.advanceTimersByTimeAsync(10_000);
  await started;
  expect(api.asked.map(({ url }) => url)).toEqual([expect.stringContaining('/typebot/')]);
  expect(api.sessions.rows).toMatchObject([{ type: 'typebot' }]);
});

it('the bot that hands the chat over to a Typebot flow still sends its last answer', async () => {
  api.add('n8n');
  api.add('typebot', { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'never' });
  api.provider.answer = async () => {
    if (!api.asked.at(-1)!.url.includes('/n8n')) return 'first question';
    await api.controllers.typebot.startBot(
      { instanceName: 'a' },
      { url: 'https://bot.example/typebot', typebot: 'flow', remoteJid: CONTACT, startSession: true },
    );
    return 'I leave you with the menu';
  };
  await api.receive('n8n', 'hello');
  expect(api.sent).toEqual(['first question', 'I leave you with the menu']);
  expect(api.sessions.rows).toMatchObject([{ type: 'typebot', status: 'opened' }]);
});

it('OpenAI credentials that the database already holds are refused with their reason', async () => {
  const { openai } = api.controllers;
  openai.integrationEnabled = true;
  // As the database answers when two requests store the same ones at once.
  api.db.openaiCreds.create.mockRejectedValueOnce(
    Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
  );
  await expect(
    openai.createOpenaiCreds({ instanceName: 'a' }, { name: 'n', apiKey: 'openai-key-b' }),
  ).rejects.toMatchObject({ status: 400, message: [expect.stringContaining('already registered')] });
});

describe('an audio among the messages that a bot groups', () => {
  const audio = (id: string) => [{ audioMessage: {} }, { key: { id } }] as const;
  const hears = (texts: Record<string, string | null>) =>
    vi
      .spyOn(api.controllers.openai.openaiService, 'speechToText')
      .mockImplementation(async (msg: any) => texts[msg.key.id]);

  it.each(BOT_NAMES)('%s gets it with every text and audio around it, in their order', async (name) => {
    vi.useFakeTimers();
    hears({ A1: 'the red one', A2: 'the $& blue one' });
    api.add(name, { debounceTime: 2 });
    api.openSession(name);
    await api.receive(name, 'good morning');
    await api.receive(name, ...audio('A1'));
    await api.receive(name, 'how much?');
    await api.receive(name, ...audio('A2'));
    await vi.advanceTimersByTimeAsync(3000);

    expect(api.asked).toHaveLength(1);
    const body = JSON.stringify(api.asked[0].body);
    expect(body).toMatch(/good morning.*the red one.*how much\?.*the \$& blue one/);
    expect(body).not.toContain('audioMessage|');
  });

  it.each(['evolutionBot', 'openai', 'dify', 'evoai', 'flowise'] as BotName[])(
    '%s gets it with the photo that came before',
    async (name) => {
      vi.useFakeTimers();
      hears({ A1: 'how much is it' });
      api.add(name, { debounceTime: 2 });
      api.openSession(name);
      await api.receive(name, { imageMessage: { caption: 'this one' }, base64: 'cGhvdG8=' });
      await api.receive(name, ...audio('A1'));
      await vi.advanceTimersByTimeAsync(3000);

      const body = JSON.stringify(api.asked[0].body);
      for (const part of ['this one', 'how much is it', 'cGhvdG8=']) expect(body).toContain(part);
      expect(body).not.toMatch(/(audio|image)Message\|/);
    },
  );

  it.each([
    ['a chat', undefined],
    ['a chat whose conversation expired', 60],
  ])('Typebot gets it in the first message of %s', async (_what, minutes) => {
    vi.useFakeTimers();
    hears({ A1: 'the red one' });
    api.add('typebot', { debounceTime: 2, expire: 5 });
    if (minutes) api.openSession('typebot', { updatedAt: minutesAgo(minutes) });
    // A flow that starts without a word gets the message at once.
    vi.mocked(axios.post).mockImplementationOnce(async () => ({ data: { sessionId: 'remote', messages: [] } }));
    await api.receive('typebot', 'good morning');
    await api.receive('typebot', ...audio('A1'));
    await vi.advanceTimersByTimeAsync(5000);

    expect(api.asked).toHaveLength(1);
    expect(api.asked[0].body.message).toMatch(/^good morning\n.*the red one$/);
  });

  it('pays for ten audios at most before one answer', async () => {
    vi.useFakeTimers();
    const hear = vi.spyOn(api.controllers.openai.openaiService, 'speechToText').mockResolvedValue('hi');
    api.add('n8n', { debounceTime: 2 });
    for (let i = 0; i < 12; i++) await api.receive('n8n', ...audio(`A${i}`));
    await vi.advanceTimersByTimeAsync(3000);
    expect(hear).toHaveBeenCalledTimes(10);
  });

  it('OpenAI says that it did not hear the audios over the limit, and the bot does not get their marks', async () => {
    vi.useFakeTimers();
    vi.spyOn(api.controllers.openai.openaiService, 'speechToText').mockResolvedValue('hi');
    api.add('openai', { debounceTime: 2 });
    for (let i = 0; i < 11; i++) await api.receive('openai', ...audio(`A${i}`));
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.sent).toEqual([expect.stringContaining("couldn't transcribe"), 'hola']);
    expect(JSON.stringify(api.asked[0].body)).not.toContain('audioMessage|');
  });

  it('OpenAI answers the text when the audio cannot be understood, and says so', async () => {
    vi.useFakeTimers();
    hears({ A1: null });
    api.add('openai', { debounceTime: 2 });
    await api.receive('openai', ...audio('A1'));
    await api.receive('openai', 'how much?');
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.sent).toEqual([expect.stringContaining("couldn't transcribe"), 'hola']);
    expect(JSON.stringify(api.asked[0].body)).toContain('how much?');
    expect(JSON.stringify(api.asked[0].body)).not.toContain('audioMessage|');
  });
});

describe('a conversation that expired', () => {
  const dispatch = async (text: string) => {
    await new ChatbotController(api.db as any, {} as any).emit(api.event({ conversation: text }) as any);
    await new Promise((resolve) => setTimeout(resolve, 30));
  };
  const price = { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'price' };
  const never = { ...price, triggerValue: 'never' };
  const askedTo = () => api.asked.map(({ url }) => url.split('/').at(-1));

  it.each([
    ['of the bot', { expire: 5 }, {}],
    ['of the settings', { expire: null }, { expire: 5 }],
  ])(
    'leaves the message to the bot of another integration that has its trigger, with the limit %s',
    async (_whose, bot, settings) => {
      api.add('dify', bot, settings);
      api.add('n8n', price);
      api.openSession('dify', { updatedAt: minutesAgo(60) });
      await dispatch('price');
      expect(askedTo()).toEqual(['n8n']);
      expect(api.sessions.rows).toMatchObject([
        { type: 'dify', status: 'closed' },
        { type: 'n8n', status: 'opened' },
      ]);

      await dispatch('and more');
      expect(askedTo()).toEqual(['n8n', 'n8n']);
    },
  );

  it('is over once for the messages that come together, and the chat is free after them', async () => {
    vi.useFakeTimers();
    api.add('dify', { expire: 5 });
    api.add('n8n', { ...price, debounceTime: 2 });
    api.openSession('dify', { updatedAt: minutesAgo(60) });
    const dispatcher = new ChatbotController(api.db as any, {} as any);
    for (const text of ['price', 'price']) void dispatcher.emit(api.event({ conversation: text }) as any);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(askedTo()).toEqual(['n8n']);
    expect(api.asked[0].body.chatInput).toBe('price\nprice');
    expect(api.sessions.rows).toMatchObject([
      { type: 'dify', status: 'closed' },
      { type: 'n8n', status: 'opened' },
    ]);

    // A chat that stayed busy would not let any other bot in.
    api.sessions.rows.length = 0;
    void dispatcher.emit(api.event({ conversation: 'hello' }) as any);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(askedTo()).toEqual(['n8n', 'chat-messages']);
  });

  it.each(['n8n', 'dify'] as BotName[])(
    'keeps together what comes after the trigger of a bot that waits (%s)',
    async (old) => {
      vi.useFakeTimers();
      api.add(old, old === 'n8n' ? { ...never, id: 'old', expire: 5 } : { id: 'old', expire: 5 });
      api.add('n8n', { ...price, debounceTime: 5 });
      api.openSession(old, { botId: 'old', updatedAt: minutesAgo(60) });
      const dispatcher = new ChatbotController(api.db as any, {} as any);
      for (const text of ['price', 'I want two']) {
        void dispatcher.emit(api.event({ conversation: text }) as any);
        await vi.advanceTimersByTimeAsync(2000);
      }
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.asked.map(({ body }) => body.chatInput)).toEqual(['price\nI want two']);
      expect(api.sessions.rows).toMatchObject([{ status: 'closed' }, { botId: 'n8n-bot', status: 'opened' }]);
    },
  );

  it.each([
    ['ignores the contact', { ignoreJids: [CONTACT] }, {}],
    ['does not listen to the owner', {}, { fromMe: true }],
  ])('a message is for the bot that takes everything when the one of its trigger %s', async (_name, bot, options) => {
    api.add('n8n', { listeningFromMe: true });
    api.add('n8n', { id: 'word', ...price, ...bot });
    await api.receive('n8n', 'price', options);
    expect(api.sessions.rows).toMatchObject([{ botId: 'n8n-bot' }]);
    expect(api.sent).toEqual(['hola']);
  });

  it('a message whose bots all ignore the contact is not for the fallback', async () => {
    api.add('n8n', { id: 'word', ...price, ignoreJids: [CONTACT] }, { n8nIdFallback: 'other' });
    api.add('n8n', { ...never, id: 'other' });
    await api.receive('n8n', 'price');
    expect(api.sent).toEqual([]);
  });

  it('leaves the message to another bot of the same integration that has its trigger', async () => {
    api.add('n8n', { ...never, expire: 5 });
    api.add('n8n', { id: 'second', ...price });
    api.openSession('n8n', { updatedAt: minutesAgo(60) });
    await dispatch('price');
    expect(api.sessions.rows).toMatchObject([{ status: 'closed' }, { botId: 'second', status: 'opened' }]);
  });

  it('goes on with its bot when the one that has the trigger ignores the contact', async () => {
    api.add('n8n', { ...never, id: 'old', expire: 5 });
    api.add('n8n', { ...price, ignoreJids: [CONTACT] });
    api.openSession('n8n', { botId: 'old', updatedAt: minutesAgo(60) });
    await dispatch('price');
    expect(api.sent).toEqual(['hola']);
    expect(api.sessions.rows).toMatchObject([{ status: 'closed' }, { botId: 'old', status: 'opened' }]);
  });

  it('leaves the message to the bot that takes everything when its own one needs a trigger', async () => {
    api.add('n8n', { ...never, expire: 5 });
    api.add('dify');
    api.openSession('n8n', { updatedAt: minutesAgo(60) });
    await dispatch('hello');
    expect(api.sessions.rows).toMatchObject([{ status: 'closed' }, { type: 'dify', status: 'opened' }]);
    expect(api.asked).toHaveLength(1);
  });

  it('starts over with the same bot before the fallback of another integration', async () => {
    api.add('n8n', { ...never, expire: 5 });
    api.add('dify', never, { difyIdFallback: 'dify-bot' });
    api.openSession('n8n', { updatedAt: minutesAgo(60) });
    await dispatch('hello');
    expect(askedTo()).toEqual(['n8n']);
    expect(api.sessions.rows).toMatchObject([{ status: 'closed' }, { type: 'n8n', status: 'opened' }]);
  });

  it.each([
    ['is still within its limit', { updatedAt: new Date() }],
    ['is paused, which has no limit', { status: 'paused', updatedAt: minutesAgo(60) }],
  ])("is nobody else's when it %s", async (_case, session) => {
    api.add('dify', { expire: 5 });
    api.add('n8n', price);
    api.openSession('dify', session);
    await dispatch('price');
    expect(askedTo()).not.toContain('n8n');
    expect(api.sessions.rows).toHaveLength(1);
  });

  it('is paused by the owner, and no other bot starts with that message', async () => {
    api.add('dify', { expire: 5 });
    api.add('n8n', { ...price, listeningFromMe: true });
    api.openSession('dify', { updatedAt: minutesAgo(60) });
    await new ChatbotController(api.db as any, {} as any).emit(
      api.event({ conversation: 'price' }, { fromMe: true }) as any,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(api.asked).toEqual([]);
    expect(api.sessions.rows).toMatchObject([{ status: 'paused' }]);
  });
});

describe('the owner answers by hand while the first audio of a chat is listened to', () => {
  const during = async (name: BotName, settings: object) => {
    api.add(name, settings);
    // A flow that starts without a greeting asks for the audio.
    if (name === 'typebot')
      vi.mocked(axios.post).mockImplementationOnce(async () => ({ data: { sessionId: 'remote', messages: [] } }));
    const listen = vi.spyOn(api.controllers.openai.openaiService, 'speechToText').mockImplementationOnce(async () => {
      await api.receive(name, 'hi, I am Eva', { fromMe: true });
      return 'hello';
    });
    await api.receive(name, { audioMessage: {} });
    expect(listen).toHaveBeenCalledTimes(1);
  };

  it.each(BOT_NAMES)('%s does not answer', async (name) => {
    await during(name, { stopBotFromMe: true });
    expect(api.sent).toEqual([]);
    expect(api.sessions.rows.filter(({ status }) => status === 'opened')).toEqual([]);
  });

  it('and the contact can start again if there was no conversation yet', async () => {
    await during('openai', { stopBotFromMe: true });
    expect(api.sessions.rows).toEqual([]);
    await api.receive('openai', 'hello again');
    expect(api.sent).toEqual(['hola']);
  });

  it.each(BOT_NAMES)('%s answers if it does not stop for the owner', async (name) => {
    await during(name, { stopBotFromMe: false });
    expect(api.sent).toEqual(['hola']);
  });
});

describe('a change asked while OpenAI listens to the first audio of a chat', () => {
  const during = async (data: object, heard: string | null = 'hello') => {
    api.add('openai');
    vi.spyOn(api.controllers.openai.openaiService, 'speechToText').mockImplementationOnce(async () => {
      await api.controllers.openai.changeStatus({ instanceName: 'a' }, { remoteJid: CONTACT, ...data });
      return heard;
    });
    await api.receive('openai', { audioMessage: {} });
  };

  it.each(['paused', 'closed', 'delete'])(
    'with stopReply leaves no answer and no conversation (%s)',
    async (status) => {
      await during({ status, stopReply: true });
      expect(api.asked).toEqual([]);
      expect(api.sent).toEqual([]);
      expect(api.sessions.rows).toEqual([]);

      // Only what was on its way: the contact can start again.
      await api.receive('openai', 'hello again');
      expect(api.sent).toEqual(['hola']);
    },
  );

  it('with stopReply does not say either that the audio was not understood', async () => {
    await during({ status: 'closed', stopReply: true }, null);
    expect(api.sent).toEqual([]);
  });

  it.each([
    ['it says that the audio was not understood', 'textMessage'],
    ['the conversation is being opened', 'create'],
  ])('with stopReply leaves no answer and no conversation while %s', async (_when, at) => {
    vi.useFakeTimers();
    api.add('openai', { debounceTime: 1 });
    vi.spyOn(api.controllers.openai.openaiService, 'speechToText').mockResolvedValue(null);
    const stop = () =>
      api.controllers.openai.changeStatus(
        { instanceName: 'a' },
        { remoteJid: CONTACT, status: 'closed', stopReply: true },
      );
    const target: any = at === 'create' ? api.sessions : api.waInstance;
    const real = target[at].getMockImplementation();
    target[at].mockImplementationOnce(async (...args: any[]) => {
      await stop();
      return real(...args);
    });
    await api.receive('openai', { audioMessage: {} });
    await api.receive('openai', 'how much?');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(target[at]).toHaveBeenCalled();
    expect(api.asked).toEqual([]);
    expect(api.sessions.rows).toEqual([]);
  });

  it('with stopReply sends no notice that waits its turn either', async () => {
    vi.useFakeTimers();
    api.add('openai');
    vi.spyOn(api.controllers.openai.openaiService, 'speechToText').mockResolvedValue(null);
    api.waInstance.isPaced = async () => false;
    const received = api.receive('openai', { audioMessage: {} });
    await vi.advanceTimersByTimeAsync(500);
    await api.controllers.openai.changeStatus(
      { instanceName: 'a' },
      { remoteJid: CONTACT, status: 'closed', stopReply: true },
    );
    await vi.advanceTimersByTimeAsync(5000);
    await received;
    expect(api.sent).toEqual([]);
  });

  it('without stopReply lets the answer out, as before', async () => {
    await during({ status: 'closed' });
    expect(api.sent).toEqual(['hola']);
  });
});

describe('a bot that is switched off or deleted while it groups messages', () => {
  const off = (name: BotName) => void (api.db[BOTS[name].bots].rows[0].enabled = false);
  const deleted = (name: BotName) => void api.db[BOTS[name].bots].rows.splice(0);

  it.each(BOT_NAMES.flatMap((name) => [true, false].map((open) => [name, open] as const)))(
    '%s does not answer (with a conversation: %s)',
    async (name, open) => {
      for (const change of [off, deleted]) {
        vi.useFakeTimers();
        api = startBots(serverModule);
        api.add(name, { debounceTime: 2 });
        if (open) api.openSession(name);
        await api.receive(name, 'good morning');
        change(name);
        await vi.advanceTimersByTimeAsync(3000);
        expect(api.asked).toEqual([]);
        expect(api.sent).toEqual([]);
        vi.useRealTimers();
      }
    },
  );

  it.each(BOT_NAMES)('%s answers when nobody touched it, also as the fallback', async (name) => {
    vi.useFakeTimers();
    const only = { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'nobody writes this' };
    api.add(name, { debounceTime: 2, ...only }, { [BOTS[name].fallback]: `${name}-bot` });
    await api.receive(name, 'good morning');
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.asked).not.toEqual([]);
    expect(api.sent).toEqual(['hola']);
  });
});
