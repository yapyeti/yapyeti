import {
  albumSchema,
  audioMessageSchema,
  buttonsMessageSchema,
  carouselMessageSchema,
  contactMessageSchema,
  eventResponseMessageSchema,
  listMessageSchema,
  locationMessageSchema,
  mediaMessageSchema,
  pinMessageSchema,
  pollMessageSchema,
  pollVoteMessageSchema,
  productMessageSchema,
  ptvMessageSchema,
  reactionMessageSchema,
  statusMessageSchema,
  stickerMessageSchema,
  templateMessageSchema,
  textMessageSchema,
} from '@validate/validate.schema';

import { Area, Description, examples, messageKey, whatsappErrors } from '../description';

const { phone, person, image } = examples;
const sent = 'The message as it was stored. Keep `key`: it is how other routes name this message.';
/** Another name of `mentionsEveryOne`. It still works. */
const oldMention = ['everyOne'];
const metaRefused = {
  400: 'The data is not valid. In the official API, also if Meta does not accept the message. The answer says why.',
};
const errors = {
  429: 'A send limit of the instance is full. Nothing was sent: try again after `Retry-After` seconds. The limits are the ones of `GET /settings/sendLimits/{instanceName}`.',
};

const message = (description: Omit<Description, 'returns' | 'status'> & { returns?: string }): Description => ({
  returns: sent,
  ...description,
  errors: { ...(description.only !== 'web' && metaRefused), ...errors, ...description.errors },
  status: 201,
});

export const messageArea: Area = {
  name: 'Messages',
  description:
    'Send messages. `number` takes a phone number with its country code, digits only, or the full address of a chat or group. An instance of your own channel (`EVOLUTION`) only sends texts, files, audio and buttons.',
  routes: {
    'POST /message/sendText/:instanceName': message({
      summary: 'Send a text',
      schema: textMessageSchema,
      unused: oldMention,
      example: { number: phone, text: 'Hello! Your order is ready.' },
    }),
    'POST /message/sendMedia/:instanceName': message({
      summary: 'Send a photo, a video, an audio file or a document',
      details:
        'Give the file in `media`, as a public URL or in base64, or upload it. A document in base64 needs `fileName`, with its extension.',
      schema: mediaMessageSchema,
      unused: oldMention,
      unchecked: {
        fileName: {
          description:
            'Name of the file, with its extension, which decides its type. Without it, a document takes the name of the uploaded file or the last part of the URL.',
        },
        mimetype: {
          description:
            'Type of the file, for example `application/pdf`. Only used when the name has no extension that says it.',
        },
      },
      isUpload: true,
      example: { number: phone, mediatype: 'image', media: image, caption: 'Our new shop' },
    }),
    'POST /message/sendAlbum/:instanceName': message({
      summary: 'Send several photos and videos together',
      only: 'web',
      errors: whatsappErrors,
      details:
        'It stops at the first file WhatsApp refuses: check `failure` and do not repeat the whole album. Counts as one message.',
      schema: albumSchema,
      example: {
        number: phone,
        medias: [
          { mediatype: 'image', media: 'https://example.com/1.jpg', caption: 'Front' },
          { mediatype: 'image', media: 'https://example.com/2.jpg', caption: 'Back' },
        ],
      },
      returns: 'The messages that left and, if one was refused, `failure` with its position and the reason.',
    }),
    'POST /message/sendWhatsAppAudio/:instanceName': message({
      summary: 'Send a voice note',
      details: 'Give the audio in `audio`, as a public URL or in base64, or upload it.',
      schema: audioMessageSchema,
      unused: oldMention,
      isUpload: true,
      example: { number: phone, audio: 'https://example.com/note.mp3' },
    }),
    'POST /message/sendPtv/:instanceName': message({
      summary: 'Send a round video note',
      only: 'web',
      details: 'Give the video in `video`, as a public URL or in base64, or upload it.',
      schema: ptvMessageSchema,
      unused: oldMention,
      isUpload: true,
      example: { number: phone, video: 'https://example.com/note.mp4' },
    }),
    'POST /message/sendSticker/:instanceName': message({
      summary: 'Send a sticker',
      only: 'web',
      details: 'Give the image in `sticker`, as a public URL or in base64, or upload it.',
      schema: stickerMessageSchema,
      unused: oldMention,
      unchecked: {
        notConvertSticker: {
          type: 'boolean',
          description: 'Send the file as it is, already a sticker. Not with a URL.',
        },
      },
      isUpload: true,
      example: { number: phone, sticker: image },
    }),
    'POST /message/sendStatus/:instanceName': message({
      summary: 'Publish a status',
      only: 'web',
      details:
        '`content` is the text, or the file as a public URL or in base64. A file can also be uploaded, without `content`. Say who can see it: `statusJidList`, or `allContacts: true`. A text also needs `backgroundColor` and a `font` from 1 to 5.',
      schema: statusMessageSchema,
      unchecked: {
        statusJidList: {
          type: 'array',
          description: 'People who can see it, by their full address or their phone number.',
          items: { type: 'string' },
        },
      },
      required: ['content'],
      isUpload: true,
      example: {
        type: 'text',
        content: 'Open today until 8',
        backgroundColor: '#008000',
        font: 1,
        statusJidList: [person],
      },
      returns:
        'The status that was published. With more than 10 people, `failedStatusJidList` has the ones it could not be sent to.',
    }),
    'POST /message/sendLocation/:instanceName': message({
      summary: 'Send a location',
      schema: locationMessageSchema,
      unused: oldMention,
      example: {
        number: phone,
        latitude: 40.4168,
        longitude: -3.7038,
        name: 'Main office',
        address: '1 Example Street',
      },
    }),
    'POST /message/sendContact/:instanceName': message({
      summary: 'Send one or more contact cards',
      schema: contactMessageSchema,
      example: {
        number: phone,
        contact: [{ fullName: 'Alex Example', wuid: examples.otherPhone, phoneNumber: '+1 555 010 0002' }],
      },
    }),
    'POST /message/sendReaction/:instanceName': message({
      summary: 'React to a message',
      details: 'One emoji. An empty text removes the reaction.',
      schema: reactionMessageSchema,
      example: { key: messageKey, reaction: '👍' },
    }),
    'POST /message/sendPoll/:instanceName': message({
      summary: 'Send a poll',
      only: 'web',
      schema: pollMessageSchema,
      unused: oldMention,
      example: { number: phone, name: 'Which day suits you?', selectableCount: 1, values: ['Monday', 'Tuesday'] },
    }),
    'POST /message/sendPollVote/:instanceName': message({
      summary: 'Vote in a poll',
      only: 'web',
      details: 'The poll must be stored on this server. An empty list removes the vote.',
      schema: pollVoteMessageSchema,
      example: { key: messageKey, options: ['Monday'] },
      returns: 'The vote that was sent, and its id in `voteMessageId`.',
    }),
    'POST /message/sendEventResponse/:instanceName': message({
      summary: 'Answer an event invitation',
      only: 'web',
      details: 'The event must be stored on this server.',
      schema: eventResponseMessageSchema,
      example: { key: messageKey, response: 'going' },
      returns: 'The answer that was sent, and its id in `responseMessageId`.',
    }),
    'POST /message/sendList/:instanceName': message({
      summary: 'Send a list to choose from',
      schema: listMessageSchema,
      unused: oldMention,
      example: {
        number: phone,
        title: 'Appointments',
        description: 'Choose a time',
        footerText: 'Reply before noon',
        buttonText: 'See times',
        sections: [{ title: 'Monday', rows: [{ title: '10:00', description: 'Main office', rowId: 'mon-10' }] }],
      },
    }),
    'POST /message/sendButtons/:instanceName': message({
      summary: 'Send buttons',
      details: `Up to three \`reply\` buttons, or up to two of \`url\`, \`call\` and \`copy\`, or a single \`pix\`: they cannot be mixed. All but \`pix\` show \`displayText\`, and each type needs its own fields:

- \`reply\`: \`id\`, which comes back when it is pressed.
- \`url\`: \`url\`.
- \`call\`: \`phoneNumber\`.
- \`copy\`: \`copyCode\`, the text that is copied.
- \`pix\`: \`currency\`, \`name\`, \`keyType\` and \`key\`. The rest of the message is not shown.

In the official API, only \`reply\` buttons, or a single \`url\` with a \`displayText\` of up to 20 characters. The texts are cut at 1024 characters, and \`footer\` at 60. When one is pressed, its \`id\` comes in \`message.interactiveReply\`.`,
      schema: buttonsMessageSchema,
      required: ['buttons'],
      unused: oldMention,
      unchecked: {
        buttons: { type: 'array', items: { type: 'object', properties: { copyCode: { type: 'string' } } } },
      },
      example: {
        number: phone,
        title: 'Your order',
        description: 'Is the address right?',
        footer: 'Order 1001',
        buttons: [
          { type: 'reply', displayText: 'Yes', id: 'yes' },
          { type: 'reply', displayText: 'No', id: 'no' },
        ],
      },
    }),
    'POST /message/sendCarousel/:instanceName': message({
      summary: 'Send cards with buttons',
      only: 'web',
      details:
        'Up to 10 cards, with one to three buttons each. The buttons are the ones of `POST /message/sendButtons/{instanceName}`, mixed as you like and without `pix`. A single card without `imageUrl` is sent as a message with buttons, with both texts.',
      schema: carouselMessageSchema,
      example: {
        number: phone,
        body: 'This week',
        cards: [
          {
            imageUrl: 'https://example.com/desk.jpg',
            body: 'Desk. Oak, 120 cm',
            footer: 'In stock',
            buttons: [{ type: 'url', displayText: 'See it', url: 'https://example.com/desk' }],
          },
          {
            imageUrl: 'https://example.com/chair.jpg',
            body: 'Chair. Oak and linen',
            footer: 'Two weeks',
            buttons: [{ type: 'reply', displayText: 'Tell me more', id: 'chair' }],
          },
        ],
      },
    }),
    'POST /message/sendProduct/:instanceName': message({
      summary: 'Send a product of a catalog',
      only: 'web',
      details: '`productId` is the `id` that `POST /business/getCatalog/{instanceName}` gives.',
      schema: productMessageSchema,
      example: {
        number: phone,
        productId: '1000000000000001',
        businessOwnerJid: `${examples.otherPhone}@s.whatsapp.net`,
        productImage: image,
        title: 'Desk',
        currencyCode: 'USD',
        priceAmount1000: 120000,
      },
    }),
    'POST /message/sendTemplate/:instanceName': message({
      summary: 'Send an approved template',
      only: 'official',
      schema: templateMessageSchema,
      unchecked: { webhookUrl: { description: 'URL that gets the changes of state of this message.' } },
      required: ['number'],
      example: {
        number: phone,
        name: 'order_ready',
        language: 'en_US',
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'Alex' }] }],
      },
    }),
    'POST /message/pinMessage/:instanceName': message({
      summary: 'Pin or unpin a message',
      only: 'web',
      errors: whatsappErrors,
      details:
        '`duration` is 7 days if you leave it out. In a group, a message of someone else also needs `key.participant`.',
      schema: pinMessageSchema,
      example: { key: messageKey, action: 'pin', duration: '24h' },
      returns: '`confirmed: false` means that WhatsApp did not answer in time: check before repeating it.',
    }),
  },
};
