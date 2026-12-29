import { JSONSchema7 } from 'json-schema';

import { messageKey } from './description';

/** What arrives when somebody writes. The integration test compares it with a real delivery. */
export const receivedMessage = {
  event: 'messages.upsert',
  instance: 'support',
  data: {
    // The ids of the messages written on an Android phone are like this one.
    key: { ...messageKey, id: 'AC5A277F7F9B6C5993EB0A1B2C3D4E5F' },
    pushName: 'Alex',
    status: 'DELIVERY_ACK',
    message: { conversation: 'Is my order ready?' },
    messageType: 'conversation',
    messageTimestamp: 1700000000,
    instanceId: '00000000-0000-4000-8000-000000000001',
    source: 'android',
  },
  destination: 'https://example.com/webhook',
  date_time: '2026-01-15T10:00:00.000Z',
  sender: '15550100000@s.whatsapp.net',
  server_url: 'https://api.example.com',
  apikey: 'key-of-the-instance',
};

const schema: JSONSchema7 = {
  type: 'object',
  properties: {
    event: {
      type: 'string',
      description:
        'The name you gave in `events`, in lower case and with dots: `MESSAGES_UPSERT` arrives as `messages.upsert`. Three also have a hyphen: `group-participants.update`, `messaging-history.set` and `typebot.change-status`. `GROUP_UPDATE` is the old name of `GROUPS_UPDATE` and arrives as `groups.update`. `APPLICATION_STARTUP` and `CONTACTS_SET` are accepted and never sent: the contacts come in `contacts.upsert`.',
    },
    instance: { type: 'string', description: 'Name of the instance.' },
    data: {
      description:
        'What happened. It depends on the event, and in some, such as the ones of chats and contacts, it can be a list.',
    },
    destination: { type: 'string', description: 'The URL of the settings.' },
    date_time: { type: 'string', description: 'When it happened, in UTC.' },
    sender: {
      type: 'string',
      description:
        'Address of the account. Only in WhatsApp Web instances that have already connected: to tell accounts apart, use `instance`.',
    },
    server_url: { type: 'string', description: 'Address of the server.' },
    apikey: {
      type: ['string', 'null'],
      description: 'Key of the instance. `null` if the server has `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`.',
    },
  },
};

export const webhooks = {
  event: {
    post: {
      operationId: 'event',
      summary: 'What your URL receives',
      description: `The server sends this POST to the URL of \`POST /webhook/set/{instanceName}\`, once per event. This is the one of a message that arrives.

\`data.key.remoteJid\` is the chat, \`data.key.fromMe\` says whether the account itself wrote it, and \`data.messageType\` names the part of \`data.message\` that has the content. A plain text comes in \`data.message.conversation\`, also when it is a reply or has a link. What a message replies to, a text or a file, is in \`data.contextInfo\`: \`stanzaId\` is the id of that message and, in WhatsApp Web instances, \`quotedMessage\` is its content.

With \`GROUP_JOIN_REQUEST\` in \`events\`, a \`group.join.request\` arrives for each person who asks to join a group (\`data.action\` is \`created\`), who stops asking (\`revoked\`) or who is turned down (\`rejected\`). \`data.id\` is the group, \`data.participant\` the person, to answer with \`POST /group/updateJoinRequests/{instanceName}\`, \`data.participantPn\` their phone or \`null\`, and \`data.method\` is \`invite_link\` when they came by the link. If you accept with rules, a second one says what they did: \`approved\`, or \`needs_review\` with the reason in \`data.reason\`. It is only in WhatsApp Web instances.

With \`ACCOUNT_LIMITS_UPDATE\` in \`events\`, an \`account.limits.update\` arrives when WhatsApp restricts the account or lifts it, and when the new chats that it has left change. \`data\` is the answer of \`GET /settings/accountLimits/{instanceName}\`, and \`data.changed\` says which of the two it is: \`restriction\` or \`newChats\`. That a date has passed does not arrive. It is only in WhatsApp Web instances.

In the official API, a pressed button has \`interactiveMessage\` or \`buttonMessage\` as \`data.messageType\`, and its text is in \`data.message.conversation\`.

The headers \`X-Instance-Name\` and \`X-Event-Type\` repeat the instance and the event.`,
      requestBody: { content: { 'application/json': { schema, example: receivedMessage } } },
      responses: {
        '2XX': { description: 'Received. What you answer is not read.' },
        default: {
          description:
            'It is sent again, up to 10 times and each time later, so the same event can arrive twice: in a message, `data.key.id` tells whether you already have it. With 400, 401, 403, 404 or 422 it is not sent again. Give the final address: a 301, 302 or 303 is followed with a GET without the event, and if that answers 2XX the event counts as received.',
        },
      },
    },
  },
};
