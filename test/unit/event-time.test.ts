import { afterEach, expect, it, vi } from 'vitest';

const { emit } = vi.hoisted(() => ({ emit: vi.fn() }));
vi.mock('@api/server.module', () => ({ eventManager: { emit } }));

import { ChannelStartupService } from '@api/services/channel.service';
import { Events } from '@api/types/wa.types';

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

it.each(['UTC', 'America/Sao_Paulo', 'Asia/Tokyo'])('the time of an event is the real one in %s', async (TZ) => {
  process.env.TZ = TZ;
  const service: any = Object.assign(Object.create(ChannelStartupService.prototype), {
    instance: { name: 'a' },
    configService: { get: () => ({}) },
  });
  emit.mockClear();
  await service.sendDataWebhook(Events.MESSAGES_UPSERT, {});
  const { dateTime } = emit.mock.calls[0][0];
  expect(dateTime).toMatch(/Z$/);
  expect(Math.abs(Date.parse(dateTime) - Date.now())).toBeLessThan(5000);
});
