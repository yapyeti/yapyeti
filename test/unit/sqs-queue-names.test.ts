import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));
vi.mock('@api/integrations/storage/s3/libs/minio.server', () => ({}));

import { EventController } from '@api/integrations/event/event.controller';
import { SqsController } from '@api/integrations/event/sqs/sqs.controller';
import { Events } from '@api/types/wa.types';

it('every event goes to the queue that was created for it', async () => {
  const created: string[] = [];
  const used: string[] = [];
  const row = { enabled: true, events: EventController.events };
  const controller = Object.assign(Object.create(SqsController.prototype), {
    ...{ name: 'sqs', status: true },
    prisma: { sqs: { upsert: async () => row, findUnique: async () => row } },
    monitor: { waInstances: { support: { instanceId: 'id' } } },
    lastRead: new Map(),
    logger: { info: vi.fn(), error: vi.fn() },
    sqs: {
      send: async ({ input }: any) => (input.QueueName ? { QueueUrl: created.push(input.QueueName) } : {}),
      sendMessage: ({ QueueUrl }: any) => used.push(QueueUrl.split('/').pop()),
    },
  });

  await controller.set('support', { sqs: { enabled: true } });
  for (const event of Object.values(Events)) await controller.emit({ instanceName: 'support', event, data: {} });

  expect(used).toContain('support_group_participants_update.fifo');
  expect(used).toContain('support_messages_upsert.fifo');
  expect(used.filter((queue) => !created.includes(queue))).toEqual([]);
});
