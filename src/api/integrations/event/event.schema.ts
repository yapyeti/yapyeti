// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { JSONSchema7 } from 'json-schema';
import { v4 } from 'uuid';

import { EventController } from './event.controller';

export * from '@api/integrations/event/pusher/pusher.schema';
export * from '@api/integrations/event/webhook/webhook.schema';

// Written out in each property: the validator resolves a "$ref" against the "$id", which is not a URL.
const event: JSONSchema7 = {
  type: 'object',
  properties: {
    enabled: { type: 'boolean', enum: [true, false] },
    events: {
      type: 'array',
      minItems: 0,
      items: {
        type: 'string',
        enum: EventController.acceptedEvents,
      },
    },
  },
  required: ['enabled'],
};

export const eventSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: { websocket: event, rabbitmq: event, nats: event, sqs: event, kafka: event },
};
