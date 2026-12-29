import {
  catalogSchema,
  collectionsSchema,
  handleLabelSchema,
  proxySchema,
  settingsSchema,
  templateDeleteSchema,
  templateEditSchema,
  templateSchema,
} from '@validate/validate.schema';

import { Area, examples, whatsappErrors } from '../description';

const number = examples.phone;
const limits = { perMinute: 10, perDay: 200, unknownPerDay: 3, typingMs: 3000 };
const metaErrors = { 400: 'The data is not valid, or Meta refused it: its own error is in the answer.' };

export const settingsArea: Area = {
  name: 'Settings',
  description: 'How an instance behaves, how fast it sends and which proxy it uses.',
  routes: {
    'POST /settings/set/:instanceName': {
      summary: 'Change the settings of an instance',
      details:
        'A new `wavoipToken` needs the global key. With the key of the instance it can only be left as it is, or removed.',
      schema: settingsSchema,
      example: {
        rejectCall: true,
        msgCall: 'We cannot take calls here. Write to us.',
        groupsIgnore: false,
        alwaysOnline: false,
        readMessages: false,
        readStatus: false,
        syncFullHistory: false,
      },
      status: 201,
      returns: 'The settings that were saved.',
      errors: { 401: 'The key is missing or wrong, or a new `wavoipToken` was sent with the key of an instance.' },
    },
    'GET /settings/find/:instanceName': {
      summary: 'Get the settings of an instance',
      returns: 'The settings, or `null` if they were never saved.',
    },
    'GET /settings/sendLimits/:instanceName': {
      summary: 'Get the send limits',
      returns: 'The limits in `sendLimits` and, in `sendStop`, why sending is stopped. `null` if it is not.',
    },
    'POST /settings/sendLimits/:instanceName': {
      summary: 'Change the send limits',
      only: 'web',
      details:
        'Replaces all the limits, so send the four of them. With `pace`, messages leave at a human pace: `{}` uses the default values, and leaving it out turns it off. With `stopNewChats`, nothing goes to people who have not written before while WhatsApp restricts the account or it has no new chats left; leaving it out turns it off.',
      unchecked: {
        perMinute: { type: 'integer', minimum: 1, maximum: 60, description: 'Messages per minute.' },
        perDay: { type: 'integer', minimum: 1, maximum: 2000, description: 'Messages in 24 hours.' },
        unknownPerDay: {
          type: 'integer',
          minimum: 0,
          maximum: 100,
          description: 'Messages in 24 hours to people who have not written before.',
        },
        typingMs: {
          type: 'integer',
          minimum: 1,
          maximum: 15000,
          description: 'How long "typing…" shows before each message, in milliseconds.',
        },
        pace: {
          type: 'object',
          properties: Object.fromEntries(
            [
              ...['readMinMs', 'readMaxMs', 'charsPerSecond', 'variationPct', 'typingMinMs', 'typingMaxMs'],
              ...['shortMinMs', 'shortMaxMs', 'gapMinMs', 'gapMaxMs', 'maxQueueMs'],
            ].map((name) => [name, { type: 'integer' }]),
          ),
        },
        stopNewChats: {
          type: 'boolean',
          description:
            'Refuse with 429 what goes to people who have not written before, while WhatsApp says that the account cannot write to them.',
        },
      },
      required: ['perMinute', 'perDay', 'unknownPerDay', 'typingMs'],
      example: limits,
      returns: 'The limits that were saved.',
      errors: { 400: 'A limit is missing or out of its range.' },
    },
    'GET /settings/accountLimits/:instanceName': {
      summary: 'Ask whether WhatsApp has limited the account',
      only: 'web',
      details:
        'Whether WhatsApp has restricted the account, until when, and how many new chats it has left. What WhatsApp does not say is `unknown`, with the reason: **it never means that there is no limit**. WhatsApp is asked at most every six hours, or after one if there is a sign of a change, so calling it often gives the same answer. To know when it changes, use the event `ACCOUNT_LIMITS_UPDATE`. Not tested with the real WhatsApp.',
      returns:
        '`restriction` and `newChats`, each with its `status`. `left` is how many people who have not written to the account it can still write to, until `renewsAt`. `checkedAt` is when WhatsApp said it.',
      errors: { 400: 'The instance is not one of WhatsApp Web.' },
    },
    'POST /settings/resumeSending/:instanceName': {
      summary: 'Send again after a warning from WhatsApp',
      details: 'Find out first why it stopped. It does not reset the counters or connect the instance.',
      returns: 'The limits, with `sendStop: null`.',
    },
    'POST /proxy/set/:instanceName': {
      summary: 'Set the proxy of an instance',
      details:
        'The server tests the proxy first, by asking an outside service for its address. If it fails, nothing is saved. `protocol` is `http`, `https`, `socks4` or `socks5`. An instance that is already connected uses it from its next connection: call `POST /instance/restart/{instanceName}`.',
      schema: proxySchema,
      example: {
        enabled: true,
        host: 'proxy.example.com',
        port: '8080',
        protocol: 'http',
        username: 'user',
        password: 'pass',
      },
      status: 201,
      returns: 'The proxy that was saved.',
      errors: { 400: 'The data is not valid, or the proxy does not work.' },
    },
    'GET /proxy/find/:instanceName': {
      summary: 'Get the proxy of an instance',
      returns: 'The proxy, or `null` if there is none.',
    },
  },
};

export const labelArea: Area = {
  name: 'Labels',
  description: 'The labels of the WhatsApp Business app.',
  only: 'web',
  routes: {
    'GET /label/findLabels/:instanceName': { summary: 'List the labels', returns: 'The labels stored on this server.' },
    'GET /label/syncLabels/:instanceName': {
      summary: 'Read the labels from WhatsApp again',
      returns: 'The labels, up to date.',
    },
    'POST /label/handleLabel/:instanceName': {
      summary: 'Put a label on a chat, or take it off',
      schema: handleLabelSchema,
      example: { number, labelId: '1', action: 'add' },
      returns: 'The chat and the label.',
    },
  },
};

export const businessArea: Area = {
  name: 'Business catalog',
  description: 'The products of a business account. Without `number`, the ones of the account itself.',
  only: 'web',
  errors: whatsappErrors,
  routes: {
    'POST /business/getCatalog/:instanceName': {
      summary: 'List the products of a business',
      details:
        '`limit` is the size of each page asked to WhatsApp, and at most 5 pages are read: with `limit: 10`, up to 50 products. With `hasMore: true` there are more: raise `limit`.',
      schema: catalogSchema,
      unchecked: { limit: { default: 10, description: 'Products per page.' } },
      example: { number, limit: 10 },
      returns: 'The products. If WhatsApp fails halfway, the ones that arrived and the reason in `catalogError`.',
      errors: { 400: 'The data is not valid, or the number does not have WhatsApp.' },
    },
    'POST /business/getCollections/:instanceName': {
      summary: 'List the collections of a business',
      details: 'At most 20.',
      schema: collectionsSchema,
      example: { number, limit: 10 },
      returns: 'The collections. If WhatsApp fails, the reason comes in `collectionsError`.',
      errors: { 400: 'The data is not valid, or the number does not have WhatsApp.' },
    },
  },
};

export const templateArea: Area = {
  name: 'Templates',
  description: 'Message templates approved by Meta.',
  only: 'official',
  routes: {
    'POST /template/create/:instanceName': {
      summary: 'Create a template',
      details:
        '`components` has the format of the WhatsApp Business API. Meta reviews the template before it can be used, and `webhookUrl` gets what it decides.',
      schema: templateSchema,
      example: {
        name: 'order_ready',
        category: 'UTILITY',
        language: 'en_US',
        components: [{ type: 'BODY', text: 'Your order is ready.' }],
      },
      status: 201,
      returns: 'The template and what Meta answered.',
      errors: metaErrors,
    },
    'POST /template/edit/:instanceName': {
      summary: 'Change a template',
      schema: templateEditSchema,
      example: {
        templateId: '1000000000000001',
        components: [{ type: 'BODY', text: 'Your order is ready to pick up.' }],
      },
      returns: 'What Meta answered.',
      errors: metaErrors,
    },
    'DELETE /template/delete/:instanceName': {
      summary: 'Delete a template',
      details: 'By name, it deletes all its languages. Add `hsmId`, its id in Meta, to delete only one.',
      schema: templateDeleteSchema,
      example: { name: 'order_ready' },
      returns: 'What Meta answered.',
      errors: metaErrors,
    },
    'GET /template/find/:instanceName': {
      summary: 'List the templates',
      returns: 'All the templates of the account in Meta.',
      errors: metaErrors,
    },
  },
};
