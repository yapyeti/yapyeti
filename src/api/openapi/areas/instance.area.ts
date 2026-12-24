import { EventController } from '@api/integrations/event/event.controller';
import { Integration } from '@api/types/wa.types';
import { instanceSchema, presenceOnlySchema } from '@validate/validate.schema';
import { JSONSchema7 } from 'json-schema';

import { Area, examples } from '../description';

const events: JSONSchema7 = { type: 'array', items: { type: 'string', enum: EventController.acceptedEvents } };
const eventSettings: JSONSchema7 = {
  type: 'object',
  description: 'Send it to turn it on, unless it has `enabled: false`.',
  properties: { enabled: { type: 'boolean', default: true }, events },
};

export const instanceArea: Area = {
  name: 'Instances',
  description: 'An instance is one WhatsApp account connected to the server. Create it, scan its QR code and use it.',
  routes: {
    'POST /instance/create': {
      summary: 'Create an instance',
      details:
        'With `qrcode: true` a WhatsApp Web instance starts connecting at once and the answer brings the QR code in `qrcode.base64`, an image that the address bar of a browser opens. If you connect it to Chatwoot here, the answer has no QR code: ask for it with `GET /instance/connect/{instanceName}`. Ask for it there too if `qrcode` has no `base64`: the code did not arrive in time, or the connection failed, and that answer says which. The `hash` of the answer is the key of the instance: use it in the `apikey` header of its routes.',
      schema: instanceSchema,
      required: ['instanceName'],
      unchecked: {
        integration: {
          type: 'string',
          enum: Object.values(Integration),
          default: Integration.WHATSAPP_BAILEYS,
          description: 'How it connects to WhatsApp.',
        },
        number: {
          description:
            'In WhatsApp Web, the phone of the account, to also get a pairing code. In the official API, the id that Meta gives to the number, not the phone.',
        },
        token: {
          description:
            'In the official API, the access token of Meta, which is required and opens every instance that has it. In the others, the key that you want for the instance: without it, one is made.',
        },
        webhook: {
          type: 'object',
          description:
            'Send it to turn it on, unless it has `enabled: false`. Without `events`, all of them. The fields are the ones of `POST /webhook/set/{instanceName}`.',
          properties: {
            enabled: { type: 'boolean', default: true },
            url: { type: 'string' },
            headers: { type: 'object' },
            byEvents: { type: 'boolean' },
            base64: { type: 'boolean' },
            events,
          },
        },
        websocket: eventSettings,
        rabbitmq: eventSettings,
        nats: eventSettings,
        sqs: eventSettings,
        kafka: eventSettings,
        chatwootAccountId: { type: 'string', description: 'With the token and the URL, connects it to Chatwoot.' },
        chatwootToken: { type: 'string' },
        chatwootUrl: { type: 'string' },
        chatwootSignMsg: { type: 'boolean', description: 'Required with Chatwoot.' },
        chatwootReopenConversation: { type: 'boolean', description: 'Required with Chatwoot.' },
        chatwootConversationPending: { type: 'boolean', description: 'Required with Chatwoot.' },
        chatwootNameInbox: { type: 'string' },
        chatwootImportContacts: { type: 'boolean' },
        chatwootImportMessages: { type: 'boolean' },
        chatwootDaysLimitImportMessages: { type: 'number' },
        chatwootMergeBrazilContacts: { type: 'boolean' },
        chatwootAutoCreate: { type: 'boolean' },
        chatwootOrganization: { type: 'string' },
        chatwootLogo: { type: 'string' },
      },
      unused: [
        // Other names of "integration" and of what goes in "webhook", "rabbitmq", "nats" and "sqs". They still work.
        'Integration',
        ...['webhookUrl', 'webhookByEvents', 'webhookBase64', 'webhookEvents'],
        ...['rabbitmqEnabled', 'rabbitmqEvents', 'natsEnabled', 'natsEvents', 'sqsEnabled', 'sqsEvents'],
      ],
      example: { instanceName: 'support', integration: Integration.WHATSAPP_BAILEYS, qrcode: true },
      status: 201,
      returns: 'The new instance, its key in `hash`, its settings and, if asked for, the QR code.',
      errors: {
        400: 'The data is not valid. Also if the name has slashes or control characters, or if another instance already has that `token`, unless both are of the official API. The answer says why.',
        403: 'The name is already in use.',
      },
    },
    'POST /instance/restart/:instanceName': {
      summary: 'Restart the connection',
      details:
        'If the answer has `waitingForCode`, the code has not arrived yet: ask for it with `GET /instance/connect/{instanceName}`.',
      returns: 'The QR code to scan or, if none is expected, the name and the state in `instance`.',
      errors: {
        400: 'The instance is not connected, or it was stopped. The answer says which: connect it with `GET /instance/connect/{instanceName}`.',
        500: 'It was not restarted: the instance is not loaded yet, or something failed. `message` says what.',
        424: 'The connection with WhatsApp closed, or the list of proxies could not be used. The answer says why, and what to do.',
      },
    },
    'GET /instance/connect/:instanceName': {
      summary: 'Connect, and get the QR code or the pairing code',
      details:
        'If it is already waiting to be linked, it gives the codes it has, and `number` changes nothing. If the answer has `waitingForCode`, the code has not arrived yet: call again after a few seconds.',
      unchecked: {
        number: {
          type: 'string',
          description: 'Phone number of the account, to get a pairing code besides the QR code.',
        },
      },
      example: { number: examples.phone },
      returns:
        'The codes to link the account. If none is expected, because it is already linked or it is not of WhatsApp Web, its state in `instance`.',
      errors: {
        400: 'WhatsApp stopped the account, or it was disconnected meanwhile. The answer says which.',
        500: 'It was not connected: the instance is not loaded yet, or something failed. `message` says what.',
        424: 'The connection with WhatsApp closed. The answer says why: WhatsApp was not reached, the list of proxies could not be used, it refused, another session uses the account, or the phone is no longer linked. Do what it says before calling again.',
      },
    },
    'GET /instance/historyStatus/:instanceName': {
      summary: 'Progress of the history that WhatsApp sends',
      returns: 'How many messages arrived and were saved. `history` is `null` if the instance is not of WhatsApp Web.',
    },
    'GET /instance/connectionState/:instanceName': {
      summary: 'State of the connection',
      returns:
        '`open` is connected, `connecting` is waiting for the QR code to be scanned, and `close` is disconnected.',
    },
    'GET /instance/fetchInstances': {
      summary: 'List the instances',
      details: 'With the global key, all of them or the ones that match. With the key of an instance, only that one.',
      unchecked: {
        instanceName: { type: 'string' },
        instanceId: { type: 'string' },
        number: { type: 'string', description: 'Only with the global key.' },
      },
      example: { instanceName: 'support' },
      errors: { 404: 'No instance has that name, id or number.' },
      returns:
        'The instances with their settings and counters. The keys come too, unless the server has `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`.',
    },
    'POST /instance/setPresence/:instanceName': {
      summary: 'Show the account as online or offline',
      only: 'web',
      details:
        'It lasts until the next connection, and wins over the `alwaysOnline` setting. For "typing…" in a chat, use `POST /chat/sendPresence/{instanceName}`.',
      schema: presenceOnlySchema,
      example: { presence: 'available' },
      status: 201,
      returns: 'The presence that was set.',
    },
    'DELETE /instance/logout/:instanceName': {
      summary: 'Log out of WhatsApp',
      details: 'The instance stays, and connecting it again needs a new QR code.',
      returns: 'It is disconnected, also if it already was.',
      errors: { 500: 'The session could not be deleted, and the instance would connect again by itself: repeat it.' },
    },
    'DELETE /instance/delete/:instanceName': {
      summary: 'Delete an instance',
      details: 'Logs out and deletes the instance with its data and stored files. There is no way back.',
      returns: 'The deletion has started.',
    },
  },
};
