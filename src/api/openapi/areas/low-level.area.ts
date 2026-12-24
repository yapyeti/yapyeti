import { Area, examples, Fields } from '../description';

const jid: Fields = { jid: { type: 'string', description: 'Address in WhatsApp.' } };
const jids: Fields = { jids: { type: 'array', items: { type: 'string' }, description: 'Addresses in WhatsApp.' } };
const { person } = examples;

export const lowLevelArea: Area = {
  name: 'Low level',
  description:
    'Direct access to the WhatsApp Web library, for whoever builds on top of it. No data is checked and the answers change with the library.',
  only: 'web',
  routes: {
    'POST /baileys/onWhatsapp/:instanceName': {
      summary: 'Check an address',
      unchecked: jid,
      required: ['jid'],
      example: { jid: person },
      returns: 'Whether it exists.',
    },
    'GET /baileys/generateMessageID/:instanceName': { summary: 'Create an id for a message', returns: 'The id.' },
    'POST /baileys/profilePictureUrl/:instanceName': {
      summary: 'Get the link to a profile picture',
      unchecked: { ...jid, type: { type: 'string', enum: ['image', 'preview'] }, timeoutMs: { type: 'integer' } },
      required: ['jid'],
      example: { jid: person, type: 'image', timeoutMs: 10000 },
      returns: 'The link.',
    },
    'POST /baileys/assertSessions/:instanceName': {
      summary: 'Prepare the encryption with some devices',
      unchecked: jids,
      required: ['jids'],
      example: { jids: [person] },
      returns: 'Whether new sessions were asked for.',
    },
    'POST /baileys/createParticipantNodes/:instanceName': {
      summary: 'Encrypt a message for some devices',
      unchecked: { ...jids, message: { type: 'object' }, extraAttrs: { type: 'object' } },
      required: ['jids', 'message'],
      example: { jids: [person], message: { conversation: 'Hello' }, extraAttrs: {} },
      returns: 'The encrypted nodes, in base64.',
    },
    'POST /baileys/getUSyncDevices/:instanceName': {
      summary: 'List the devices of some people',
      unchecked: { ...jids, useCache: { type: 'boolean' }, ignoreZeroDevices: { type: 'boolean' } },
      required: ['jids'],
      example: { jids: [person], useCache: true, ignoreZeroDevices: false },
      returns: 'The devices.',
    },
    'POST /baileys/generateMessageTag/:instanceName': { summary: 'Create a tag for a request', returns: 'The tag.' },
    'POST /baileys/sendNode/:instanceName': {
      summary: 'Send a raw node to WhatsApp',
      details: 'No send limit counts it.',
      unchecked: { stanza: { type: 'object', description: 'The node: `tag`, `attrs` and `content`.' } },
      required: ['stanza'],
      example: { stanza: { tag: 'presence', attrs: { type: 'available' } } },
      returns: 'It left. The answer of WhatsApp, if any, does not come here.',
    },
    'POST /baileys/signalRepositoryDecryptMessage/:instanceName': {
      summary: 'Decrypt a message',
      unchecked: {
        ...jid,
        type: { type: 'string', enum: ['pkmsg', 'msg'] },
        ciphertext: { type: 'string', description: 'In base64.' },
      },
      required: ['jid', 'type', 'ciphertext'],
      example: { jid: person, type: 'msg', ciphertext: 'MwohBQ==' },
      returns: 'The content, in base64.',
    },
    'POST /baileys/getAuthState/:instanceName': {
      summary: 'Get the account that is connected',
      returns: 'Its addresses, its name and the signed data of the linked device.',
    },
  },
};
