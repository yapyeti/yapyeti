// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { JSONSchema7 } from 'json-schema';
import { v4 } from 'uuid';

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

export const s3Schema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    id: { type: 'string' },
    type: { type: 'string' },
    messageId: { type: ['string', 'integer'], description: 'Id that the database gave to the message.' },
  },
  ...isNotEmpty('id', 'type', 'messageId'),
};

export const s3UrlSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    id: { type: 'string', pattern: '\\d+', minLength: 1 },
    expiry: { type: ['integer', 'string'], pattern: '^\\d+$', description: 'Seconds, from 1 to 604800.' },
  },
  ...isNotEmpty('id'),
  required: ['id'],
};
