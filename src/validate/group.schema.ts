// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { JSONSchema7 } from 'json-schema';
import { v4 } from 'uuid';

import { groupId, oneOf, people, schema } from './common.schema';

const isNotEmpty = (...propertyNames: string[]): JSONSchema7 => {
  const properties = {};
  propertyNames.forEach(
    (property) =>
      (properties[property] = {
        minLength: 1,
        description: `The "${property}" cannot be empty`,
      }),
  );
  return {
    if: {
      propertyNames: {
        enum: [...propertyNames],
      },
    },
    then: { properties },
  };
};

export const createGroupSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    subject: { type: 'string' },
    description: { type: 'string' },
    profilePicture: { type: 'string' },
    promoteParticipants: { type: 'boolean', enum: [true, false] },
    participants: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        minLength: 10,
        pattern: '\\d+',
        description: '"participants" must be an array of numeric strings',
      },
    },
  },
  required: ['subject', 'participants'],
  ...isNotEmpty('subject', 'description', 'profilePicture'),
};

export const groupJidSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string', pattern: '^[\\d-]+@g.us$' },
  },
  required: ['groupJid'],
  ...isNotEmpty('groupJid'),
};

export const getParticipantsSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    getParticipants: { type: 'string', enum: ['true', 'false'] },
  },
  required: ['getParticipants'],
  ...isNotEmpty('getParticipants'),
};

export const groupSendInviteSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    description: { type: 'string' },
    numbers: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        minLength: 10,
        pattern: '\\d+',
        description: '"numbers" must be an array of numeric strings',
      },
    },
  },
  required: ['groupJid', 'description', 'numbers'],
  ...isNotEmpty('groupJid', 'description', 'numbers'),
};

export const groupInviteSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    inviteCode: { type: 'string', pattern: '^[a-zA-Z0-9]{22}$' },
  },
  required: ['inviteCode'],
  ...isNotEmpty('inviteCode'),
};

export const AcceptGroupInviteSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    inviteCode: { type: 'string', pattern: '^[a-zA-Z0-9]{22}$' },
  },
  required: ['inviteCode'],
  ...isNotEmpty('inviteCode'),
};

export const updateParticipantsSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    action: {
      type: 'string',
      enum: ['add', 'remove', 'promote', 'demote'],
    },
    participants: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        minLength: 10,
        pattern: '\\d+',
        description: '"participants" must be an array of numeric strings',
      },
    },
    inviteOnAddFailure: {
      type: 'boolean',
      enum: [true, false],
      description:
        'When true and action is "add", send a private invite if WhatsApp blocks the add with an add_request response.',
    },
    inviteCaption: {
      type: 'string',
      description: 'Optional caption for the private invite message sent when inviteOnAddFailure is enabled.',
    },
  },
  required: ['groupJid', 'action', 'participants'],
  ...isNotEmpty('groupJid', 'action'),
};

export const updateSettingsSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    action: {
      type: 'string',
      enum: ['announcement', 'not_announcement', 'locked', 'unlocked'],
    },
  },
  required: ['groupJid', 'action'],
  ...isNotEmpty('groupJid', 'action'),
};

export const toggleEphemeralSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    expiration: {
      type: 'number',
      enum: [0, 86400, 604800, 7776000],
    },
  },
  required: ['groupJid', 'expiration'],
  ...isNotEmpty('groupJid', 'expiration'),
};

export const updateGroupPictureSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    image: { type: 'string' },
  },
  required: ['groupJid', 'image'],
  ...isNotEmpty('groupJid', 'image'),
};

export const updateGroupSubjectSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    subject: { type: 'string' },
  },
  required: ['groupJid', 'subject'],
  ...isNotEmpty('groupJid', 'subject'),
};

export const updateGroupDescriptionSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    description: { type: 'string' },
  },
  required: ['groupJid', 'description'],
  ...isNotEmpty('groupJid', 'description'),
};

export const updateMemberAddModeSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    groupJid: { type: 'string' },
    mode: {
      type: 'string',
      enum: ['admin_add', 'all_member_add'],
    },
  },
  required: ['groupJid', 'mode'],
  ...isNotEmpty('groupJid', 'mode'),
};

export const groupJoinRequestsSchema = schema({
  groupJid: groupId('groupJid'),
  action: oneOf('approve', 'reject'),
  participants: people(),
});
const joinRule: JSONSchema7 = {
  type: 'object',
  properties: {
    groupJid: groupId('groupJid'),
    phones: {
      type: 'array',
      minItems: 1,
      maxItems: 5000,
      items: {
        type: 'string',
        pattern: '^[1-9]\\d{6,14}$',
        description: 'Each of "phones" must be a phone number with country code, digits only',
      },
    },
    phonePrefixes: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'string',
        pattern: '^[1-9]\\d{0,6}$',
        description: 'Each of "phonePrefixes" must be how the phones begin, with country code, digits only: "34"',
      },
    },
  },
  required: ['groupJid'],
  // The group and at least one more: with the group alone, it would accept everybody.
  minProperties: 2,
  additionalProperties: false,
  description: 'Each rule needs "groupJid" and "phones", "phonePrefixes" or both, and nothing else',
};

/** A name written wrong would leave a rule out in silence, so no other is taken. */
export const groupJoinRulesSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    enabled: { type: 'boolean' },
    perDay: { type: 'integer', minimum: 1, maximum: 100, description: '"perDay" must be from 1 to 100' },
    secondsBetween: {
      type: 'integer',
      minimum: 5,
      maximum: 3600,
      description: '"secondsBetween" must be from 5 to 3600',
    },
    rules: { type: 'array', maxItems: 100, items: joinRule },
  },
  minProperties: 1,
  additionalProperties: false,
};
export const groupJoinApprovalSchema = schema({ groupJid: groupId('groupJid'), mode: oneOf('on', 'off') });
export const groupRequestsJidSchema = schema({ groupJid: groupId('groupJid') });
