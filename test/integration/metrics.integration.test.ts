import { expect, it } from 'vitest';

import { call } from './client';

it.each([{}, { 'x-forwarded-for': '10.0.0.100' }, { 'x-real-ip': '10.0.0.100' }])(
  'closes /metrics to an address that is not listed, with headers %j',
  async (headers) => {
    const res = await call('/metrics', { headers });
    expect(res.status).toBe(403);
    expect(res.text).not.toContain('evolution_instance');
  },
);
