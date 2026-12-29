import { JSONSchema7, JSONSchema7Definition } from 'json-schema';
import { v4 } from 'uuid';

const callId: JSONSchema7Definition = {
  type: 'string',
  pattern: '^[A-Za-z0-9_-]{1,64}$',
  description: 'callId must be the id of a call (letters, digits, "-" and "_")',
};

// About 8 MB of audio once decoded; the service checks the decoded size too.
const audio: JSONSchema7Definition = {
  type: 'string',
  maxLength: 11_200_000,
  description: 'audio must be a base64 clip (or a data: URI), not a URL or a path',
};

const record: JSONSchema7Definition = { type: 'boolean' };
const maxDurationSeconds: JSONSchema7Definition = { type: 'integer', minimum: 5, maximum: 3600 };
const bridge: JSONSchema7Definition = { type: 'boolean' };

/** Who a call is transferred to. Always a full number: the list that allows it takes no prefixes either. */
const transferTarget: JSONSchema7Definition = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['whatsapp', 'phone'] },
    number: {
      type: 'string',
      pattern: '^[1-9][0-9]{4,14}$',
      description: 'number must be a full number with its country code, digits only (15550100000)',
    },
  },
  required: ['type', 'number'],
  additionalProperties: false,
};

export const voipPlaceSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { type: 'string', minLength: 5, maxLength: 64, description: 'number must be a phone number or a jid' },
    audio,
    record,
    maxDurationSeconds,
    bridge,
  },
  required: ['number'],
  additionalProperties: false,
};

export const voipAcceptSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: { callId, audio, record, maxDurationSeconds, bridge },
  required: ['callId'],
  additionalProperties: false,
};

export const voipCallIdSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: { callId },
  required: ['callId'],
  additionalProperties: false,
};

export const voipPlaySchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: { callId, audio },
  required: ['callId', 'audio'],
  additionalProperties: false,
};

export const voipTransferSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    callId,
    sessionId: { ...(callId as object), description: 'sessionId must be the id that the voice connector was given' },
    target: transferTarget,
  },
  required: ['target'],
  // Not at the top: its description would replace the message of the other rules.
  allOf: [
    {
      description: 'send callId or sessionId, not both',
      oneOf: [{ required: ['callId'] }, { required: ['sessionId'] }],
    },
  ],
  additionalProperties: false,
};

export const voipStatusSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: { callId },
  additionalProperties: false,
};

/** The history gives its own id to each call: whoever calls chooses the `callId`, and can repeat it. */
const historyId = '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const date: JSONSchema7Definition = { type: 'string', format: 'date-time' };

export const voipHistorySchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    direction: { type: 'string', enum: ['incoming', 'outgoing'] },
    since: { ...(date as object), description: 'since must be a date like 2026-01-15T10:00:00Z' },
    until: { ...(date as object), description: 'until must be a date like 2026-01-15T10:00:00Z' },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    cursor: {
      type: 'string',
      pattern: `^[0-9]{13}_${historyId}$`,
      description: 'cursor must be the nextCursor of the page before',
    },
  },
  additionalProperties: false,
};

export const voipRecordingSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    callId,
    id: { type: 'string', pattern: `^${historyId}$`, description: 'id must be the id of a call of the history' },
  },
  // Not at the top: its description would replace the message of the other rules.
  allOf: [{ description: 'send callId or id, not both', oneOf: [{ required: ['callId'] }, { required: ['id'] }] }],
  additionalProperties: false,
};

export const voipConnectorSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    url: {
      type: 'string',
      maxLength: 2_048,
      pattern: '^(wss?://[^\\s]+)?$',
      description: 'connector.url must be a ws:// or wss:// URL, or "" to use the connector of the server',
    },
    token: {
      type: 'string',
      maxLength: 4_096,
      pattern: '^[\\x21-\\x7e]*$',
      description: 'connector.token must be printable text without spaces, or "" to clear it',
    },
    sharePeer: { type: 'boolean' },
  },
  additionalProperties: false,
};

const DESTINATION = '^([*]|[1-9][0-9]{0,13}[*]|[1-9][0-9]{4,14})$';
const concurrentCalls: JSONSchema7 = { type: 'integer', minimum: 1, maximum: 100 };

export const voipLimitsSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    allowedDestinations: {
      type: 'array',
      uniqueItems: true,
      maxItems: 1_000,
      items: {
        type: 'string',
        pattern: DESTINATION,
        description: 'limits.allowedDestinations takes full numbers (15550100000), prefixes (1555*) or "*" for anyone',
      },
    },
    maxConcurrentCalls: concurrentCalls,
    maxCallsPerDay: { type: 'integer', minimum: 0, maximum: 10_000 },
    maxAnswersPerDay: { type: 'integer', minimum: 0, maximum: 10_000 },
    maxAnswersPerCaller: { type: 'integer', minimum: 0, maximum: 10_000 },
    maxCallSeconds: { type: 'integer', minimum: 5, maximum: 3_600 },
    transferDestinations: { type: 'array', uniqueItems: true, maxItems: 50, items: transferTarget },
    maxTransfersPerDay: { type: 'integer', minimum: 0, maximum: 10_000 },
    maxTransfersPerCaller: { type: 'integer', minimum: 0, maximum: 10_000 },
    instanceCanChange: { type: 'boolean' },
    instanceMaxConcurrentCalls: concurrentCalls,
  },
  additionalProperties: false,
};

const destinations: JSONSchema7 = {
  type: 'array',
  uniqueItems: true,
  minItems: 1,
  maxItems: 100,
  items: {
    type: 'string',
    pattern: DESTINATION,
    description: 'add and remove take full numbers (15550100000), prefixes (1555*) or "*" for anyone',
  },
};

/** The rest of the limits is not here: the key of an instance never reaches it. */
export const voipLimitsChangeSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: { add: destinations, remove: destinations, maxConcurrentCalls: concurrentCalls },
  minProperties: 1,
  additionalProperties: false,
};

export const voipSettingsSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    autoAnswer: { type: 'boolean' },
    autoAnswerMode: { type: 'string', enum: ['list', 'all'] },
    autoAnswerNumbers: {
      type: 'array',
      uniqueItems: true,
      maxItems: 100,
      items: { type: 'string', pattern: '^[1-9][0-9]{4,14}$' },
    },
    autoAnswerDelayMs: { type: 'integer', minimum: 0, maximum: 30_000 },
    record,
    audio: { ...(audio as object), description: 'audio must be a base64 clip, or "" to clear it' },
    bridge,
    connector: voipConnectorSchema,
    limits: voipLimitsSchema,
  },
  additionalProperties: false,
};
