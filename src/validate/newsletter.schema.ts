import { JSONSchema7Definition } from 'json-schema';

import { inviteCode, oneOf, schema } from './common.schema';

const newsletterJid: JSONSchema7Definition = {
  type: 'string',
  pattern: '^\\d{5,40}@newsletter$',
  description: '"newsletterJid" must look like "120363000000000000@newsletter"',
};
const position: JSONSchema7Definition = { type: 'integer', minimum: 0 };

export const newsletterCreateSchema = schema(
  {
    name: {
      type: 'string',
      pattern: '\\S',
      maxLength: 100,
      description: '"name" must have between 1 and 100 characters',
    },
    description: { type: 'string', maxLength: 2048, description: '"description" must have at most 2048 characters' },
  },
  ['name'],
);
export const newsletterFindSchema = schema({ newsletterJid, inviteCode }, []);
export const newsletterJidSchema = schema({ newsletterJid });
export const newsletterMessagesSchema = schema(
  { newsletterJid, count: { type: 'integer', minimum: 1, maximum: 100 }, since: position, after: position },
  ['newsletterJid'],
);
export const newsletterPublishSchema = schema(
  {
    newsletterJid,
    text: { type: 'string', pattern: '\\S', description: '"text" cannot be empty' },
    mediatype: oneOf('image', 'video'),
    media: { type: 'string', minLength: 1 },
    caption: { type: 'string' },
  },
  ['newsletterJid'],
);
