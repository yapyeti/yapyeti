// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { ChannelStartupService } from '@api/services/channel.service';
import { configService } from '@config/env.config';
import { jsonPath } from '@utils/jsonPath';

const asProvider = (provider: string) => {
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation((key: any) =>
    key === 'DATABASE' ? { ...get(key), PROVIDER: provider } : get(key),
  );
};

afterEach(() => vi.restoreAllMocks());

describe('jsonPath', () => {
  it('is an array on PostgreSQL and a JSONPath string on MySQL', () => {
    asProvider('postgresql');
    expect(jsonPath('id')).toEqual(['id']);
    asProvider('mysql');
    expect(jsonPath('id')).toBe('$.id');
  });
});

describe('ChannelStartupService.fetchMessages on MySQL', () => {
  it('filters the message key with JSONPath strings', async () => {
    asProvider('mysql');
    const findMany = vi.fn(async (_query: any) => []);
    const count = vi.fn(async (_query: any) => 0);
    // The id has an index, and the filter of Prisma does not use it: its rows are looked for first.
    const $queryRaw = vi.fn(async (_query: any) => [{ id: 'row-1' }, { id: 'row-2' }]);
    const service = Object.assign(Object.create(ChannelStartupService.prototype), {
      instance: { id: 'instance-1' },
      prismaRepository: { $queryRaw, message: { count, findMany } },
    });

    await service.fetchMessages({ where: { key: { id: 'ABC', fromMe: false, remoteJid: '1001@s.whatsapp.net' } } });

    expect($queryRaw).toHaveBeenCalledOnce();
    const { sql, values } = $queryRaw.mock.calls[0][0];
    expect(sql).toContain("'$.id'");
    expect(values).toEqual(['instance-1', 'ABC', 'ABC']);
    for (const asked of [count, findMany]) {
      const { where } = asked.mock.calls[0][0];
      expect(where.instanceId).toBe('instance-1');
      expect(where.AND).toEqual(
        expect.arrayContaining([
          { id: { in: ['row-1', 'row-2'] } },
          { key: { path: '$.fromMe', equals: false } },
          { key: { path: '$.remoteJid', equals: '1001@s.whatsapp.net' } },
        ]),
      );
    }
  });
});
