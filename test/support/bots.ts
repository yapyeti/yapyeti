import { vi } from 'vitest';

import { BaseChatbotController } from '@api/integrations/chatbot/base-chatbot.controller';
import { DifyController } from '@api/integrations/chatbot/dify/controllers/dify.controller';
import { DifyService } from '@api/integrations/chatbot/dify/services/dify.service';
import { EvoaiController } from '@api/integrations/chatbot/evoai/controllers/evoai.controller';
import { EvoaiService } from '@api/integrations/chatbot/evoai/services/evoai.service';
import { EvolutionBotController } from '@api/integrations/chatbot/evolutionBot/controllers/evolutionBot.controller';
import { EvolutionBotService } from '@api/integrations/chatbot/evolutionBot/services/evolutionBot.service';
import { FlowiseController } from '@api/integrations/chatbot/flowise/controllers/flowise.controller';
import { FlowiseService } from '@api/integrations/chatbot/flowise/services/flowise.service';
import { lastReplies } from '@api/integrations/chatbot/last-replies';
import { N8nController } from '@api/integrations/chatbot/n8n/controllers/n8n.controller';
import { N8nService } from '@api/integrations/chatbot/n8n/services/n8n.service';
import { OpenaiController } from '@api/integrations/chatbot/openai/controllers/openai.controller';
import { OpenaiService } from '@api/integrations/chatbot/openai/services/openai.service';
import { TypebotController } from '@api/integrations/chatbot/typebot/controllers/typebot.controller';
import { TypebotService } from '@api/integrations/chatbot/typebot/services/typebot.service';
import { configService } from '@config/env.config';
import axios from 'axios';

/** The seven bots, with their real controllers and services, over tables kept in memory and a provider of the test. */

type Row = Record<string, any>;

// As Prisma does: a condition whose value is undefined is no condition.
const matches = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([field, wanted]) => {
    if (wanted === undefined) return true;
    if (field === 'OR') return wanted.some((option: Row) => matches(row, option));
    if (wanted === null || typeof wanted !== 'object') return (row[field] ?? null) === wanted;
    if ('not' in wanted) return (row[field] ?? null) !== wanted.not;
    if ('in' in wanted) return wanted.in.includes(row[field]);
    throw new Error(`The tables in memory do not know the filter ${JSON.stringify(wanted)}`);
  });

// Prisma takes the rows it points to either by their column or by `connect`, not one of each.
const FOREIGN_KEY = /^(instanceId|openaiCredsId|\w+IdFallback)$/;
function assertOneWay(data: Row) {
  const given = Object.keys(data).filter((field) => data[field] !== undefined);
  const column = given.find((field) => FOREIGN_KEY.test(field));
  if (column && given.some((field) => data[field]?.connect)) throw new Error(`Unknown argument \`${column}\``);
}

export function table(rows: Row[] = []) {
  let sequence = 0;
  const all = (where?: Row) => rows.filter((row) => matches(row, where));
  const newestFirst = (found: Row[], orderBy?: Row) =>
    orderBy?.createdAt === 'desc' ? [...found].sort((a, b) => b.createdAt - a.createdAt) : found;
  const change = (row: Row, data: Row) => {
    assertOneWay(data);
    for (const [field, value] of Object.entries(data)) if (value !== undefined) row[field] = value;
    row.updatedAt = new Date();
    return { ...row };
  };
  const one = (where: Row) => {
    const [row] = all(where);
    if (!row) throw new Error('Record to update not found.');
    return row;
  };

  return {
    rows,
    findFirst: vi.fn(async ({ where, orderBy }: Row = {}) => {
      const [row] = newestFirst(all(where), orderBy);
      return row ? { ...row } : null;
    }),
    findUnique: vi.fn(async ({ where }: Row) => {
      const [row] = all(where);
      return row ? { ...row } : null;
    }),
    findMany: vi.fn(async ({ where }: Row = {}) => all(where).map((row) => ({ ...row }))),
    create: vi.fn(async ({ data }: Row) => {
      assertOneWay(data);
      const { Instance, ...fields } = data;
      const row: Row = {
        id: `row-${++sequence}`,
        createdAt: new Date(Date.now() + sequence),
        updatedAt: new Date(),
        ...fields,
        ...(Instance ? { instanceId: Instance.connect.id } : {}),
      };
      rows.push(row);
      return { ...row };
    }),
    update: vi.fn(async ({ where, data }: Row) => change(one(where), data)),
    updateMany: vi.fn(async ({ where, data }: Row) => ({ count: all(where).map((row) => change(row, data)).length })),
    delete: vi.fn(async ({ where }: Row) => rows.splice(rows.indexOf(one(where)), 1)[0]),
    deleteMany: vi.fn(async ({ where }: Row = {}) => {
      const gone = all(where);
      for (const row of gone) rows.splice(rows.indexOf(row), 1);
      return { count: gone.length };
    }),
  };
}

type Kind = {
  type: string;
  bots: string;
  settings: string;
  fallback: string;
  bot: Row;
  /** What the provider answers when it says `text`. */
  says: (text: string) => unknown;
};

const typebotText = (text: string) => ({
  sessionId: 'remote',
  messages: [{ id: 'm', type: 'text', content: { richText: [{ children: [{ text }] }] } }],
  input: { type: 'text input' },
});

export const BOTS: Record<string, Kind> = {
  evolutionBot: {
    type: 'evolution',
    bots: 'evolutionBot',
    settings: 'evolutionBotSetting',
    fallback: 'botIdFallback',
    bot: { apiUrl: 'https://bot.example/evolution' },
    says: (message) => ({ message }),
  },
  typebot: {
    type: 'typebot',
    bots: 'typebot',
    settings: 'typebotSetting',
    fallback: 'typebotIdFallback',
    bot: { url: 'https://bot.example/typebot', typebot: 'flow' },
    says: typebotText,
  },
  openai: {
    type: 'openai',
    bots: 'openaiBot',
    settings: 'openaiSetting',
    fallback: 'openaiIdFallback',
    bot: { botType: 'chatCompletion', model: 'm', openaiCredsId: 'creds' },
    says: (content) => ({ choices: [{ message: { content } }] }),
  },
  dify: {
    type: 'dify',
    bots: 'dify',
    settings: 'difySetting',
    fallback: 'difyIdFallback',
    bot: { apiUrl: 'https://bot.example/dify', apiKey: 'k', botType: 'chatBot' },
    says: (answer) => ({ answer, conversation_id: 'remote-conversation' }),
  },
  n8n: {
    type: 'n8n',
    bots: 'n8n',
    settings: 'n8nSetting',
    fallback: 'n8nIdFallback',
    bot: { webhookUrl: 'https://bot.example/n8n' },
    says: (output) => ({ output }),
  },
  evoai: {
    type: 'evoai',
    bots: 'evoai',
    settings: 'evoaiSetting',
    fallback: 'evoaiIdFallback',
    bot: { agentUrl: 'https://bot.example/evoai', apiKey: 'k' },
    says: (text) => ({ result: { artifacts: [{ parts: [{ type: 'text', text }] }] } }),
  },
  flowise: {
    type: 'flowise',
    bots: 'flowise',
    settings: 'flowiseSetting',
    fallback: 'flowiseIdFallback',
    bot: { apiUrl: 'https://bot.example/flowise' },
    says: (text) => ({ text }),
  },
};

export type BotName = keyof typeof BOTS;
export const BOT_NAMES = Object.keys(BOTS) as BotName[];

export const CONTACT = '00000000001@s.whatsapp.net';

const DEFAULTS = {
  expire: 0,
  keywordFinish: 'bye',
  delayMessage: 1,
  unknownMessage: '',
  listeningFromMe: false,
  stopBotFromMe: true,
  keepOpen: true,
  debounceTime: 0,
  ignoreJids: [],
  splitMessages: false,
  timePerChar: 0,
};

/** One API with instance `a`. Filled into the mock of `@api/server.module`, as the dispatcher reads it from there. */
export function startBots(serverModule: Row) {
  // A provider that never answers in one test does not keep the chat in the next one.
  (BaseChatbotController as any).busyChats.clear();
  (lastReplies as any).conversations.clear();
  const db: Row = {
    instance: table([
      { id: 'id-a', name: 'a', token: 'token-of-a', number: '1' },
      { id: 'id-b', name: 'b', token: 'token-of-b', number: '2' },
    ]),
    integrationSession: table(),
    openaiCreds: table([
      { id: 'creds', instanceId: 'id-a', name: 'main', apiKey: 'openai-key' },
      { id: 'creds-b', instanceId: 'id-b', name: 'other', apiKey: 'openai-key-b' },
    ]),
  };
  for (const { bots, settings } of Object.values(BOTS)) {
    db[bots] = table();
    db[settings] = table();
  }

  const sent: string[] = [];
  const say = (text: string) => void sent.push(text);
  const waInstance: Row = {
    instanceName: 'a',
    instanceId: 'id-a',
    token: 'token-of-a',
    integration: 'WHATSAPP-BAILEYS',
    isPaced: async () => true,
    whileTyping: (_jid: string, run: () => Promise<unknown>) => run(),
    textMessage: vi.fn(async ({ text }: Row) => say(text)),
    mediaMessage: vi.fn(async ({ media }: Row) => say(media)),
    audioWhatsapp: vi.fn(async ({ audio }: Row) => say(audio)),
    listMessage: vi.fn(async () => say('[list]')),
    buttonMessage: vi.fn(async () => say('[buttons]')),
    sendDataWebhook: vi.fn(),
  };
  const monitor: any = { waInstances: { a: waInstance } };

  /** Requests to the providers, in order, and what each one answers. */
  const asked: Array<{ url: string; body: any }> = [];
  const provider = { answer: async (_body: any): Promise<string> => 'hola' };
  const kindOf = (url: string) =>
    Object.entries(BOTS).find(([name]) =>
      url.includes(`bot.example/${name === 'evolutionBot' ? 'evolution' : name}`),
    )?.[1];

  vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: any) => {
    const kind = kindOf(url);
    if (!kind) return { data: {} };
    asked.push({ url, body });
    return { data: kind.says(await provider.answer(body)) };
  });

  const openai: any = new OpenaiService(monitor, db as any, configService);
  openai.initClient = function () {
    this.client = {
      chat: {
        completions: {
          create: async (body: any) => {
            asked.push({ url: 'openai', body });
            return BOTS.openai.says(await provider.answer(body));
          },
        },
      },
    };
    return this.client;
  };

  const d = db as any;
  const controllers: Record<string, any> = {
    evolutionBot: new EvolutionBotController(new EvolutionBotService(monitor, d, configService, openai), d, monitor),
    typebot: new TypebotController(new TypebotService(monitor, configService, d, openai), d, monitor),
    openai: new OpenaiController(openai, d, monitor),
    dify: new DifyController(new DifyService(monitor, d, configService, openai), d, monitor),
    n8n: new N8nController(new N8nService(monitor, d, configService, openai), d, monitor),
    evoai: new EvoaiController(new EvoaiService(monitor, d, configService, openai), d, monitor),
    flowise: new FlowiseController(new FlowiseService(monitor, d, configService, openai), d, monitor),
  };
  for (const [name, controller] of Object.entries(controllers)) {
    controller.integrationEnabled = false;
    serverModule[`${name}Controller`] = controller;
  }

  const add = (name: BotName, bot: Row = {}, settings: Row = {}) => {
    const kind = BOTS[name];
    controllers[name].integrationEnabled = true;
    if (!db[kind.settings].rows.length)
      db[kind.settings].rows.push({ id: `${name}-settings`, instanceId: 'id-a', ...DEFAULTS, ...settings });
    const row = {
      id: `${name}-bot`,
      instanceId: 'id-a',
      enabled: true,
      triggerType: 'all',
      ...DEFAULTS,
      ...kind.bot,
      ...bot,
    };
    db[kind.bots].rows.push(row);
    return row;
  };

  const openSession = (name: BotName, session: Row = {}) => {
    const row = {
      id: `${name}-session`,
      instanceId: 'id-a',
      remoteJid: CONTACT,
      sessionId: '1-remote',
      status: 'opened',
      type: BOTS[name].type,
      botId: `${name}-bot`,
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(),
      ...session,
    };
    db.integrationSession.rows.push(row);
    return row;
  };

  let messages = 0;
  const event = (message: Row, { fromMe = false, remoteJid = CONTACT, key = {} }: Row = {}) => ({
    instance: { instanceName: 'a', instanceId: 'id-a' },
    remoteJid,
    msg: { key: { id: `M${++messages}`, fromMe, remoteJid, ...key }, pushName: 'Ana', message },
  });
  /** A message as the channel hands it to one integration, until it is answered. */
  const receive = (name: BotName, message: string | Row, options: Row = {}): Promise<void> =>
    controllers[name].emit(event(typeof message === 'string' ? { conversation: message } : message, options));

  return {
    db,
    sent,
    asked,
    provider,
    controllers,
    waInstance,
    add,
    openSession,
    receive,
    event,
    sessions: db.integrationSession,
  };
}
