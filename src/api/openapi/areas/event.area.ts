import { eventSchema, pusherSchema, webhookSchema } from '@validate/validate.schema';

import { Area, Description } from '../description';

const transports = ['websocket', 'rabbitmq', 'nats', 'sqs', 'kafka'] as const;
type Transport = (typeof transports)[number];

const names = { websocket: 'WebSocket', rabbitmq: 'RabbitMQ', nats: 'NATS', sqs: 'Amazon SQS', kafka: 'Kafka' };
const events = ['MESSAGES_UPSERT', 'CONNECTION_UPDATE'];
const saved = 'The settings that were saved.';
const orOff = 'Empty if the server has it turned off.';
const found = (name: string, off = ''): Description => ({
  summary: `Get the events sent by ${name}`,
  returns: ['The settings, or `null` if there are none.', off].filter(Boolean).join(' '),
});
/** Where to listen in each one. */
const arrival: Record<Transport, string> = {
  websocket:
    'Connect a Socket.IO client to the address of the server followed by `/` and the name of the instance, with its key as `apikey` in the query, in a header or in `auth`. Each event arrives with its name, such as `messages.upsert`.',
  rabbitmq:
    'Each event has a queue, such as `support.messages.upsert`, in an exchange with the name of the instance. With `RABBITMQ_GLOBAL_ENABLED=true`, the server also puts the events of all the instances in queues of its own.',
  nats: 'Each event has a subject, such as `support.messages.upsert`.',
  sqs: 'Each event has a queue, such as `support_messages_upsert.fifo`. If the server has `SQS_GLOBAL_ENABLED=true`, the queues and the events are the ones of the server and this route changes nothing.',
  kafka: 'Each event has a topic, such as `evolution.support.messages.upsert`: the first part is `KAFKA_TOPIC_PREFIX`.',
};

const transportRoutes = (transport: Transport): Record<string, Description> => ({
  [`POST /${transport}/set/:instanceName`]: {
    summary: `Send the events by ${names[transport]}`,
    details: `Only with \`${transport.toUpperCase()}_ENABLED=true\` on the server. Without \`events\`, all of them. ${arrival[transport]} It brings the fields of the webhook, except \`destination\`.`,
    schema: eventSchema,
    required: [transport],
    unused: transports.filter((other) => other !== transport),
    example: { [transport]: { enabled: true, events } },
    status: 201,
    returns: `${saved} ${orOff}`,
  },
  [`GET /${transport}/find/:instanceName`]: found(names[transport], orOff),
});

export const eventArea: Area = {
  name: 'Events',
  description:
    'What the server tells you when something happens: a message arrives, the connection changes. Choose how to get it. The webhook is the simplest: a POST to your URL per event.',
  routes: {
    'POST /webhook/set/:instanceName': {
      summary: 'Send the events to a URL',
      details: [
        'What your URL receives is under **Webhooks**, at the end of the page. Without `events`, all of them. With `byEvents`, each event goes to its own path after the URL, such as `/messages-upsert`.',
        'With `base64`, the messages that arrive with a file bring it inside, in `message.base64`. It takes effect at once. In the official channels, not the stickers. In an instance of your own channel (`EVOLUTION`), it is for what you send, when the server has no S3: without either of them, the event does not carry the file.',
        '`headers` are sent with every event: use one to check that the events are yours. One called `jwt_key` is not sent: it signs a token (JWT, HS256) that lasts 10 minutes and goes in `Authorization: Bearer`. Each attempt has its own.',
        'An address of an internal network, such as `localhost`, gets nothing unless the server has `OUTBOUND_ALLOW_PRIVATE_NETWORK=true`. This route accepts it all the same, and says it in `warnings`.',
      ].join('\n\n'),
      schema: webhookSchema,
      example: {
        webhook: { enabled: true, url: 'https://example.com/webhook', byEvents: false, base64: false, events },
      },
      status: 201,
      returns: 'The settings that were saved. With `warnings`, something will not work.',
    },
    'GET /webhook/find/:instanceName': found('webhook'),
    ...transportRoutes('websocket'),
    ...transportRoutes('rabbitmq'),
    ...transportRoutes('nats'),
    'POST /pusher/set/:instanceName': {
      summary: 'Send the events by Pusher',
      details:
        'Only with `PUSHER_ENABLED=true` on the server. Without `events`, all of them. The channel has the name of the instance or, with `PUSHER_PRIVATE_CHANNELS=true` on the server, `private-` and its id. An event of more than 10 KB is not sent, and only the log of the server says it: messages with a photo or a video can go over it. A QR code goes without its image.',
      schema: pusherSchema,
      example: {
        pusher: {
          enabled: true,
          appId: '1000001',
          key: 'app-key',
          secret: 'app-secret',
          cluster: 'eu',
          useTLS: true,
          events,
        },
      },
      status: 201,
      returns: saved,
    },
    'GET /pusher/find/:instanceName': found('Pusher', orOff),
    ...transportRoutes('sqs'),
    ...transportRoutes('kafka'),
  },
};
