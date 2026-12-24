import type { InstanceDto } from '@api/dto/instance.dto';

type Loose = InstanceDto & Record<string, any>;

/** The loose fields of each event channel, with the name that they have inside its object. */
const EVENT_FIELDS: Record<string, Record<string, string>> = {
  webhook: { webhookUrl: 'url', webhookByEvents: 'byEvents', webhookBase64: 'base64', webhookEvents: 'events' },
  rabbitmq: { rabbitmqEnabled: 'enabled', rabbitmqEvents: 'events' },
  nats: { natsEnabled: 'enabled', natsEvents: 'events' },
  sqs: { sqsEnabled: 'enabled', sqsEvents: 'events' },
};

/**
 * `POST /instance/create` has two ways of saying some things, and its validator knows the old one. Here they become
 * the current one, which wins when both come.
 */
export function withCurrentNames(data: InstanceDto): InstanceDto {
  const loose = data as Loose;
  if (!data.integration && loose.Integration) data.integration = loose.Integration;

  for (const [channel, fields] of Object.entries(EVENT_FIELDS)) {
    // What turns it on. Without that, the rest says nothing.
    const isAsked = channel === 'webhook' ? loose.webhookUrl : loose[`${channel}Enabled`];
    if (loose[channel] || !isAsked) continue;

    const given = Object.entries(fields).filter(([name]) => loose[name] !== undefined);
    loose[channel] = Object.fromEntries(given.map(([name, current]) => [current, loose[name]]));
  }
  return data;
}
