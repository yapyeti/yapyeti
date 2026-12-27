import { Area, examples, Fields } from '../description';

const verifyMeta: Fields = {
  'hub.mode': { type: 'string' },
  'hub.verify_token': { type: 'string' },
  'hub.challenge': { type: 'string' },
};
const verifyExample = {
  'hub.mode': 'subscribe',
  'hub.verify_token': 'token-of-the-server',
  'hub.challenge': '1158201444',
};
/** What Meta sends. The hub passes it on unchanged. */
const metaEvents = {
  unchecked: {
    object: { type: 'string', description: 'Always `whatsapp_business_account`: anything else is ignored.' },
    entry: { type: 'array', items: { type: 'object' }, description: 'What happened, as Meta writes it.' },
  } satisfies Fields,
  example: {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '1000000000000002',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550100000', phone_number_id: '1000000000000001' },
              contacts: [{ profile: { name: 'Alex' }, wa_id: examples.phone }],
              messages: [
                { from: examples.phone, id: 'wamid.1', timestamp: '1767225600', type: 'text', text: { body: 'Hello' } },
              ],
            },
          },
        ],
      },
    ],
  },
};
const notStored = 'The message could not be stored. Send it again later.';

export const incomingArea: Area = {
  name: 'Incoming webhooks',
  description:
    'Where other services leave what happens on their side. You give them these addresses; you do not call them.',
  routes: {
    'POST /webhook/evolution': {
      summary: 'Receive a message from your own channel',
      details: 'For instances that connect to your own service instead of WhatsApp.',
      access:
        'Does not take the `apikey` header. It checks the `x-webhook-secret` header: the secret of the instance or, if it has none, the common one of the server. With neither, anyone can write here.',
      unchecked: {
        numberId: { type: 'string', description: 'The `number` of the instance.' },
        key: {
          type: 'object',
          properties: { id: { type: 'string' }, remoteJid: { type: 'string' }, fromMe: { type: 'boolean' } },
        },
        pushName: { type: 'string', description: 'Name of the person who writes.' },
        message: { type: 'object' },
        messageType: { type: 'string' },
      },
      required: ['numberId'],
      example: {
        numberId: '100001',
        key: { id: examples.messageId, remoteJid: examples.phone, fromMe: false },
        pushName: 'Alex',
        message: { conversation: 'Hello' },
        messageType: 'conversation',
      },
      returns: 'It was received. Empty if no instance has that `numberId`.',
      errors: { 400: '`key.remoteJid` is missing.', 401: 'The secret is wrong.', 503: notStored },
    },
    'POST /webhook/evolution/secret/:instanceName': {
      summary: 'Create the secret of your own channel',
      details: 'It replaces the previous one, which stops working.',
      status: 201,
      returns: 'The secret. It is only shown here: keep it.',
      errors: { 400: 'The instance is of another kind.' },
    },
    'DELETE /webhook/evolution/secret/:instanceName': {
      summary: 'Remove the secret of your own channel',
      details: 'The instance takes the common secret of the server again.',
      returns: 'It was removed.',
      errors: { 400: 'The instance is of another kind.' },
    },
    'GET /webhook/meta': {
      summary: 'Meta checks this address',
      access: 'Does not take the `apikey` header. Meta sends the token of `WA_BUSINESS_TOKEN_WEBHOOK`.',
      unchecked: verifyMeta,
      example: verifyExample,
      returns: 'The text Meta sent in `hub.challenge`.',
      errors: { 400: null, 403: 'The token is not the one of `WA_BUSINESS_TOKEN_WEBHOOK`.' },
    },
    'POST /webhook/meta': {
      summary: 'Receive the events of Meta',
      ...metaEvents,
      access:
        'Does not take the `apikey` header. With `WA_BUSINESS_APP_SECRET` on the server, it checks the `X-Hub-Signature-256` signature. Without it, anyone can write here.',
      returns: 'It was received.',
      errors: { 401: 'The signature is wrong.', 503: notStored },
    },
    'GET /webhook/evohub': {
      summary: 'The hub checks this address',
      access: 'Does not take the `apikey` header. The hub sends the token of `EVOLUTION_HUB_TOKEN_WEBHOOK`.',
      unchecked: verifyMeta,
      example: verifyExample,
      returns: 'The text the hub sent in `hub.challenge`.',
      errors: { 400: null, 403: 'The token is not the one of `EVOLUTION_HUB_TOKEN_WEBHOOK`.' },
    },
    'POST /webhook/evohub': {
      summary: 'Receive the events of the hub',
      ...metaEvents,
      access:
        'Does not take the `apikey` header. With `EVOLUTION_HUB_WEBHOOK_SECRET` on the server, it checks the `X-Hub-Signature-256` signature. Without it, anyone can write here.',
      returns: 'It was received.',
      errors: { 401: 'The signature is wrong.', 503: notStored },
    },
    'POST /chatwoot/webhook/:instanceName': {
      summary: 'Receive the messages written in Chatwoot',
      access:
        'Does not take the `apikey` header. The address that `POST /chatwoot/set/{instanceName}` gives to a new connection has a secret at the end. An older one without it accepts anyone: send `secureWebhook: true` to add it.',
      unchecked: { event: { type: 'string' }, message_type: { type: 'string' }, content: { type: 'string' } },
      query: { secret: { type: 'string', description: 'The secret of that address.' } },
      errors: { 400: 'Chatwoot is off on the server.', 401: 'The secret is wrong.', 404: null },
      example: { event: 'message_created', message_type: 'outgoing', content: 'Hello' },
      returns:
        'It was received. It also answers 200, with `null`, if there is no instance with that name or it is not connected to Chatwoot.',
    },
  },
};

const id = '00000000-0000-4000-8000-000000000001';

export const hubArea: Area = {
  name: 'Hub',
  description:
    'Connect numbers of the official API of WhatsApp through the hub. Needs the hub key on the server. If the hub refuses a request, the answer has the status of the hub: a 401 can also mean that the hub key of the server is wrong.',
  routes: {
    'GET /evohub/plan': {
      summary: 'Get the plan of the account in the hub',
      returns: 'The plan, as the hub gives it.',
    },
    'GET /evohub/meta-app-options': {
      summary: 'List the Meta apps that can be used',
      returns: 'The options, as the hub gives them.',
    },
    'GET /evohub/channels': {
      summary: 'List the channels of the hub',
      unchecked: { type: { type: 'string', enum: ['whatsapp', 'facebook', 'instagram'] } },
      example: { type: 'whatsapp' },
      returns: 'The channels.',
    },
    'GET /evohub/channels/:id': {
      summary: 'Get a channel of the hub',
      returns: 'The channel. Careful: it brings its token.',
      errors: { 400: 'The id is not a UUID.', 404: 'The hub does not have that channel.' },
    },
    'GET /evohub/available-channels': {
      summary: 'List the WhatsApp channels without an instance here',
      returns: 'The channels.',
    },
    'POST /evohub/link-existing': {
      summary: 'Create an instance for a channel that already exists',
      unchecked: {
        hub_channel_id: { type: 'string', description: 'Id of the channel in the hub.' },
        instanceName: { type: 'string', description: 'Without it, a name with the id of the number.' },
      },
      required: ['hub_channel_id'],
      example: { hub_channel_id: id, instanceName: 'support' },
      status: 201,
      returns: 'The new instance, as in `POST /instance/create`.',
      errors: {
        422: 'The channel is not connected to a number yet.',
        502: 'The hub did not accept the address for the events. Nothing was created.',
      },
    },
    'POST /evohub/provision': {
      summary: 'Create a channel in the hub',
      unchecked: {
        instanceName: { type: 'string', description: 'Name of the channel.' },
        meta_app_mode: { type: 'string', description: '`shared`, or the id of your own Meta app in the hub.' },
      },
      required: ['instanceName'],
      example: { instanceName: 'support', meta_app_mode: 'shared' },
      returns: 'The token of the channel, its id, and the link to open to connect the number.',
    },
    'POST /evohub/channels/:id/meta-connect': {
      summary: 'Connect a channel to its number in Meta',
      details: 'The data comes from the sign-up window of Meta.',
      unchecked: {
        phone_number_id: { type: 'string' },
        waba_id: { type: 'string' },
        business_id: { type: 'string' },
        auth_code: { type: 'string' },
        connection_mode: { type: 'string', enum: ['shared', 'byo'] },
      },
      required: ['phone_number_id', 'waba_id', 'business_id', 'auth_code', 'connection_mode'],
      example: {
        phone_number_id: '1000000000000001',
        waba_id: '1000000000000002',
        business_id: '1000000000000003',
        auth_code: 'code-from-meta',
        connection_mode: 'shared',
      },
      returns: 'What the hub answered.',
    },
  },
};
