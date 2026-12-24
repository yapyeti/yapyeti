import {
  newsletterCreateSchema,
  newsletterFindSchema,
  newsletterJidSchema,
  newsletterMessagesSchema,
  newsletterPublishSchema,
} from '@validate/validate.schema';

import { Area, examples, whatsappErrors } from '../description';

const newsletterJid = examples.channel;

export const newsletterArea: Area = {
  name: 'Channels',
  description: 'WhatsApp channels, which WhatsApp calls newsletters inside.',
  only: 'web',
  errors: whatsappErrors,
  routes: {
    'GET /newsletter/find/:instanceName': {
      summary: 'Get a channel',
      details: 'Give `newsletterJid` or `inviteCode`, not both.',
      schema: newsletterFindSchema,
      example: { newsletterJid },
      returns: 'The channel.',
    },
    'GET /newsletter/messages/:instanceName': {
      summary: 'Read the posts of a channel',
      details:
        '`count` is up to 100, and 20 if you leave it out. To know how the views and reactions of older posts changed, give `since`, in unix seconds, and in `after` the `serverId` of a post.',
      schema: newsletterMessagesSchema,
      example: { newsletterJid, count: 20 },
      returns: 'The posts, with their views and reactions.',
    },
    'POST /newsletter/create/:instanceName': {
      summary: 'Create a channel',
      schema: newsletterCreateSchema,
      example: { name: 'Offers', description: 'Every Monday' },
      status: 201,
      returns: 'The new channel.',
    },
    'POST /newsletter/follow/:instanceName': {
      summary: 'Follow a channel',
      schema: newsletterJidSchema,
      example: { newsletterJid },
      status: 201,
      returns: 'The channel it follows now.',
    },
    'POST /newsletter/unfollow/:instanceName': {
      summary: 'Stop following a channel',
      schema: newsletterJidSchema,
      example: { newsletterJid },
      status: 201,
      returns: 'The channel it no longer follows.',
    },
    'POST /newsletter/publish/:instanceName': {
      summary: 'Publish a post',
      details:
        'Send `text`, or `mediatype` (`image` or `video`) with `media` (a public URL, or base64) and, if you like, `caption`. It counts for the send limits.',
      schema: newsletterPublishSchema,
      example: { newsletterJid, text: 'New opening hours from Monday' },
      status: 201,
      returns: 'The post. `confirmed: false` means that WhatsApp did not answer in time: check before repeating it.',
      errors: { 429: 'A send limit is full. Nothing was sent: try again after `Retry-After` seconds.' },
    },
    'DELETE /newsletter/delete/:instanceName': {
      summary: 'Delete a channel',
      details: 'Only its owner can. There is no way back.',
      schema: newsletterJidSchema,
      example: { newsletterJid },
      returns: 'The channel. `deleted` is `null` if WhatsApp accepted it and it could not be checked.',
    },
  },
};
