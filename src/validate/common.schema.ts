import { JSONSchema7, JSONSchema7Definition } from 'json-schema';
import { v4 } from 'uuid';

export const schema = (
  properties: Record<string, JSONSchema7Definition>,
  required = Object.keys(properties),
): JSONSchema7 => ({ $id: v4(), type: 'object', properties, required });

export const oneOf = (...values: (string | number)[]): JSONSchema7Definition => ({ enum: values });

export const groupId = (name: string): JSONSchema7Definition => ({
  type: 'string',
  pattern: '^[\\d-]{5,40}@g\\.us$',
  description: `"${name}" must look like "120363000000000000@g.us"`,
});

export const inviteCode: JSONSchema7Definition = {
  type: 'string',
  pattern: '^[a-zA-Z0-9_-]{16,64}$',
  description: '"inviteCode" must be the code of the invite link, without the link',
};

// Digits only, or a full jid: a longer run of digits would be read as a group.
export const person: JSONSchema7Definition = {
  type: 'string',
  pattern: '^(\\d{7,15}|\\d{5,20}@(s\\.whatsapp\\.net|lid))$',
  description: 'Each participant must be a phone number with country code (digits only) or a jid',
};

export const people = (minItems = 1): JSONSchema7Definition => ({
  type: 'array',
  minItems,
  maxItems: 1024,
  uniqueItems: true,
  items: person,
});
