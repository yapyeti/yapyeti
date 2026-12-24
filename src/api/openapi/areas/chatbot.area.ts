import {
  chatwootSchema,
  difyIgnoreJidSchema,
  difySchema,
  difySettingSchema,
  difyStatusSchema,
  evoaiIgnoreJidSchema,
  evoaiSchema,
  evoaiSettingSchema,
  evoaiStatusSchema,
  evolutionBotIgnoreJidSchema,
  evolutionBotSchema,
  evolutionBotSettingSchema,
  evolutionBotStatusSchema,
  flowiseIgnoreJidSchema,
  flowiseSchema,
  flowiseSettingSchema,
  flowiseStatusSchema,
  n8nIgnoreJidSchema,
  n8nSchema,
  n8nSettingSchema,
  n8nStatusSchema,
  openaiCredsSchema,
  openaiIgnoreJidSchema,
  openaiSchema,
  openaiSettingSchema,
  openaiStatusSchema,
  typebotIgnoreJidSchema,
  typebotSchema,
  typebotSettingSchema,
  typebotStartSchema,
  typebotStatusSchema,
} from '@validate/validate.schema';
import { JSONSchema7 } from 'json-schema';

import { Area, Description, examples, Fields } from '../description';

const { person: remoteJid, id } = examples;
const keyword = { enabled: true, triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'help' };
const noBot = 'There is no instance with that name, or it has no bot with that id.';
const whyNot =
  'The data is not valid. Also if the trigger lacks something, or if another bot has it. The answer says why.';
const pauses: Fields = {
  splitMessages: { type: 'boolean', description: 'Send each paragraph as a message.' },
  timePerChar: { type: 'integer', description: 'Pause per character between those messages, in milliseconds.' },
};

type Bot = {
  /** First part of the path. */
  route: string;
  name: string;
  description: string;
  /** When it is not the usual switch. */
  needs?: string;
  /** Name of the id in the path. */
  param: string;
  schemas: { bot: JSONSchema7; settings: JSONSchema7; status: JSONSchema7; ignore: JSONSchema7 };
  example: Record<string, unknown>;
  bot?: Pick<Description, 'unchecked' | 'unused' | 'details'>;
  settings?: Pick<Description, 'unchecked' | 'unused'> & { example?: Record<string, unknown> };
  /** The other name of "fallbackId", which the validator knows. It still works. */
  fallback: string;
  more?: Record<string, Description>;
};

/** Every bot has the same ten routes. */
function botArea({
  route,
  name,
  description,
  needs,
  param,
  schemas,
  example,
  bot,
  settings,
  fallback,
  more,
}: Bot): Area {
  // The others keep it and never send it.
  const onlyTypebot = route === 'typebot' ? [] : ['unknownMessage'];
  const saved: Pick<Description, 'schema' | 'example' | 'unchecked' | 'unused'> = {
    schema: schemas.bot,
    example: { ...keyword, ...example },
    unchecked: bot?.unchecked,
    unused: [...(bot?.unused ?? []), ...onlyTypebot],
  };

  return {
    name,
    description: `${description} ${needs ?? `Only with \`${route.toUpperCase()}_ENABLED=true\` on the server.`}`,
    routes: {
      [`POST /${route}/create/:instanceName`]: {
        summary: 'Create a bot',
        details: [
          bot?.details,
          'It answers the messages that match its trigger: `keyword` needs `triggerOperator` and `triggerValue`, and `advanced` needs `triggerValue`. Fields you leave out take the value of the settings.',
        ]
          .filter(Boolean)
          .join(' '),
        ...saved,
        status: 201,
        errors: { 400: whyNot },
        returns: 'The new bot. Its `id` names it in the other routes.',
      },
      [`GET /${route}/find/:instanceName`]: { summary: 'List the bots', returns: 'The bots of the instance.' },
      [`GET /${route}/fetch/:${param}/:instanceName`]: {
        summary: 'Get a bot',
        returns: 'The bot, or `null` if the instance has none with that id.',
      },
      [`PUT /${route}/update/:${param}/:instanceName`]: {
        summary: 'Change a bot',
        details: 'Send the whole bot, not only what changes.',
        ...saved,
        errors: {
          400: whyNot,
          404: noBot,
        },
        returns: 'The bot as it is now.',
      },
      [`DELETE /${route}/delete/:${param}/:instanceName`]: {
        summary: 'Delete a bot',
        details: 'Its open conversations end too.',
        errors: { 404: noBot },
        returns: 'The id of the bot that was deleted.',
      },
      [`POST /${route}/settings/:instanceName`]: {
        summary: 'Change the settings that bots share',
        schema: schemas.settings,
        unchecked: {
          ...settings?.unchecked,
          fallbackId: {
            type: 'string',
            description: 'Id of the bot that answers when no trigger matches. Empty, none does.',
          },
        },
        unused: [...(settings?.unused ?? []), ...onlyTypebot, fallback],
        example: {
          expire: 20,
          keywordFinish: 'bye',
          delayMessage: 1000,
          listeningFromMe: false,
          stopBotFromMe: true,
          keepOpen: false,
          debounceTime: 5,
          ignoreJids: ['@g.us'],
          // Typebot decides its own pauses, and is the only one with an answer for what it does not understand.
          ...(route === 'typebot'
            ? { unknownMessage: 'Sorry, I did not understand that' }
            : { splitMessages: false, timePerChar: 0 }),
          ...settings?.example,
        },
        returns: 'The settings that were saved.',
      },
      [`GET /${route}/fetchSettings/:instanceName`]: {
        summary: 'Get the settings that bots share',
        returns: 'The settings.',
      },
      [`POST /${route}/changeStatus/:instanceName`]: {
        summary: 'Pause, resume or end the conversation of a bot',
        details:
          '`paused` lets a person take over, `opened` gives the chat back to the bot, `closed` ends the conversation and `delete` deletes it. Without `keepOpen` in the settings, `closed` deletes it too. With `stopReply`, an answer that was on its way is not sent.',
        schema: schemas.status,
        example: { remoteJid, status: 'paused' },
        returns: 'The chat and its state.',
      },
      [`GET /${route}/fetchSessions/:${param}/:instanceName`]: {
        summary: 'List the conversations of a bot',
        unchecked: { remoteJid: { type: 'string', description: 'Only the ones of this chat, by its full address.' } },
        example: { remoteJid },
        returns: 'The conversations and their state.',
      },
      [`POST /${route}/ignoreJid/:instanceName`]: {
        summary: 'Choose which chats bots do not answer',
        details:
          '`@g.us` ignores all groups and `@s.whatsapp.net` all people.' +
          (route === 'openai' ? ' First save the settings or create a bot.' : ''),
        schema: schemas.ignore,
        example: { remoteJid, action: 'add' },
        returns: 'The chats that are ignored now.',
      },
      ...more,
    },
  };
}

export const chatbotAreas: Area[] = [
  botArea({
    route: 'evolutionBot',
    name: 'Bot of your own',
    description: 'Each message goes to your URL, and what it answers is sent to the chat.',
    needs: 'On unless the server has `EVOLUTIONBOT_ENABLED=false`.',
    param: 'evolutionBotId',
    schemas: {
      bot: evolutionBotSchema,
      settings: evolutionBotSettingSchema,
      status: evolutionBotStatusSchema,
      ignore: evolutionBotIgnoreJidSchema,
    },
    example: { apiUrl: 'https://example.com/bot', apiKey: 'key-of-your-bot' },
    fallback: 'botIdFallback',
  }),
  botArea({
    route: 'typebot',
    name: 'Typebot',
    description:
      'Conversations drawn in Typebot. The flow decides its messages and its pauses: `splitMessages` and `timePerChar` are kept and do nothing.',
    param: 'typebotId',
    schemas: {
      bot: typebotSchema,
      settings: typebotSettingSchema,
      status: typebotStatusSchema,
      ignore: typebotIgnoreJidSchema,
    },
    example: { url: 'https://typebot.example.com', typebot: 'my-flow' },
    bot: {
      unchecked: { keepOpen: { type: 'boolean' }, debounceTime: { type: 'integer' } },
    },
    fallback: 'typebotIdFallback',
    more: {
      'POST /typebot/start/:instanceName': {
        summary: 'Start a flow in a chat',
        details:
          'Without `startSession`, only the first messages of the flow are sent. With `startSession: true` the flow goes on with what the person answers, and more things change: the conversations that the chat had open with any bot end and, if the instance has no bot with that `url` and `typebot`, one is created **and stays on**. Look for it with `GET /typebot/find/{instanceName}`.',
        schema: typebotStartSchema,
        unchecked: {
          startSession: { type: 'boolean', default: false },
          variables: {
            type: 'array',
            items: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' } } },
            description: 'Values for the variables of the flow.',
          },
        },
        example: {
          remoteJid,
          url: 'https://typebot.example.com',
          typebot: 'my-flow',
          startSession: false,
          variables: [{ name: 'name', value: 'Alex' }],
        },
        returns: 'The flow that was asked for.',
        errors: { 400: 'The data is not valid, or Typebot did not start the flow. The answer says why.' },
      },
    },
  }),
  botArea({
    route: 'openai',
    name: 'OpenAI',
    description: 'Answers written by a model or an assistant of OpenAI, and voice notes turned into text.',
    param: 'openaiBotId',
    schemas: {
      bot: openaiSchema,
      settings: openaiSettingSchema,
      status: openaiStatusSchema,
      ignore: openaiIgnoreJidSchema,
    },
    example: {
      openaiCredsId: id,
      botType: 'chatCompletion',
      model: 'gpt-4o-mini',
      systemMessages: ['You help the customers of a shop.'],
      maxTokens: 300,
    },
    bot: {
      details: 'An `assistant` needs `assistantId`, and `chatCompletion` needs `model` and `maxTokens`.',
      unchecked: pauses,
    },
    settings: { unchecked: pauses, example: { openaiCredsId: id, speechToText: true } },
    fallback: 'openaiIdFallback',
    more: {
      'POST /openai/creds/:instanceName': {
        summary: 'Save a key of OpenAI',
        details:
          'Bots and settings name it by its id, in `openaiCredsId`. An instance cannot have the same name or key twice.',
        schema: openaiCredsSchema,
        example: { name: 'main', apiKey: 'your-openai-key' },
        status: 201,
        returns: 'The key that was saved, with its id.',
      },
      'GET /openai/creds/:instanceName': {
        summary: 'List the keys of OpenAI',
        returns: 'The keys, and the assistants of each one.',
      },
      'DELETE /openai/creds/:openaiCredsId/:instanceName': {
        summary: 'Delete a key of OpenAI',
        details:
          'The bots that use it are deleted too. It fails while it is the key of the settings: change it there first.',
        returns: 'The id of the key that was deleted.',
        errors: {
          400: 'It is the key of the settings.',
          404: 'There is no instance with that name, or it has no key with that id.',
        },
      },
      'GET /openai/getModels/:instanceName': {
        summary: 'List the models of OpenAI',
        unchecked: {
          openaiCredsId: { type: 'string', description: 'Which key to use. Without it, the one of the settings.' },
        },
        example: { openaiCredsId: id },
        returns: 'The models that the key can use.',
      },
    },
  }),
  botArea({
    route: 'dify',
    name: 'Dify',
    description: 'Apps and agents of Dify.',
    param: 'difyId',
    schemas: { bot: difySchema, settings: difySettingSchema, status: difyStatusSchema, ignore: difyIgnoreJidSchema },
    example: { botType: 'chatBot', apiUrl: 'https://dify.example.com/v1', apiKey: 'app-key' },
    fallback: 'difyIdFallback',
  }),
  botArea({
    route: 'flowise',
    name: 'Flowise',
    description: 'Flows of Flowise.',
    param: 'flowiseId',
    schemas: {
      bot: flowiseSchema,
      settings: flowiseSettingSchema,
      status: flowiseStatusSchema,
      ignore: flowiseIgnoreJidSchema,
    },
    example: { apiUrl: 'https://flowise.example.com/api/v1/prediction/my-flow', apiKey: 'flow-key' },
    fallback: 'flowiseIdFallback',
  }),
  botArea({
    route: 'n8n',
    name: 'n8n',
    description: 'Workflows of n8n that start with a webhook.',
    param: 'n8nId',
    schemas: { bot: n8nSchema, settings: n8nSettingSchema, status: n8nStatusSchema, ignore: n8nIgnoreJidSchema },
    example: { webhookUrl: 'https://n8n.example.com/webhook/my-flow', basicAuthUser: 'user', basicAuthPass: 'pass' },
    // Another name of "basicAuthPass". It still works.
    bot: { unused: ['basicAuthPassword'] },
    fallback: 'botIdFallback',
  }),
  botArea({
    route: 'evoai',
    name: 'Evo AI',
    description: 'Agents that speak the A2A protocol.',
    param: 'evoaiId',
    schemas: {
      bot: evoaiSchema,
      settings: evoaiSettingSchema,
      status: evoaiStatusSchema,
      ignore: evoaiIgnoreJidSchema,
    },
    example: { agentUrl: 'https://agents.example.com/a2a/my-agent', apiKey: 'agent-key' },
    fallback: 'botIdFallback',
  }),
  {
    name: 'Chatwoot',
    description: 'Answer the chats from Chatwoot. Only with `CHATWOOT_ENABLED=true` on the server.',
    routes: {
      'POST /chatwoot/set/:instanceName': {
        summary: 'Connect the instance to Chatwoot',
        details: 'With `autoCreate`, it creates the inbox. `signMsg` puts the name of the agent before each message.',
        schema: chatwootSchema,
        unchecked: {
          ignoreJids: {
            description: 'Chats that do not go to Chatwoot. `@g.us` is all groups and `@s.whatsapp.net` all people.',
          },
          organization: { type: 'string', description: 'Name of the contact that gives notices.' },
          logo: { type: 'string', description: 'URL of its picture.' },
        },
        example: {
          enabled: true,
          accountId: '1',
          token: 'chatwoot-token',
          url: 'https://chatwoot.example.com',
          signMsg: true,
          reopenConversation: true,
          conversationPending: false,
          nameInbox: 'Support',
          autoCreate: true,
        },
        status: 201,
        returns: 'The settings that were saved and, in `webhook_url`, the address to give to Chatwoot.',
      },
      'GET /chatwoot/find/:instanceName': {
        summary: 'Get the connection with Chatwoot',
        returns: 'The settings and the address to give to Chatwoot. `enabled: false` if there are none.',
      },
    },
  },
];
