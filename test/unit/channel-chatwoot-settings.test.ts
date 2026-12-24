import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { ChannelStartupService } from '@api/services/channel.service';

it('the instance knows from the start who its Chatwoot has to ignore', async () => {
  const saved = { enabled: true, accountId: '1', ignoreJids: ['@g.us'] };
  const channel: any = Object.create(ChannelStartupService.prototype);
  Object.assign(channel, {
    configService: { get: () => ({ ENABLED: true }) },
    prismaRepository: { chatwoot: { findUnique: async () => saved } },
    instance: { id: 'id' },
    localChatwoot: {},
  });
  await channel.loadChatwoot();
  expect(channel.localChatwoot).toMatchObject(saved);
});
