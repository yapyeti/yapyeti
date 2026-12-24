import { describe, expect, it } from 'vitest';

import { isMetricsAddressAllowed, isMetricsUser } from '@utils/metricsAccess';

const basic = (credentials: string) => `Basic ${Buffer.from(credentials).toString('base64')}`;

describe('isMetricsUser', () => {
  it.each(['plain', 'with:colon', ':starts', 'ends:', 'a:b:c'])('lets the password %j in', (password) => {
    expect(isMetricsUser(basic(`prometheus:${password}`), 'prometheus', password)).toBe(true);
  });

  it.each(['prometheus:with', 'prometheus:with:other', 'prometheus:', 'prometheus', 'other:with:colon', '', ':'])(
    'keeps %j out',
    (credentials) => {
      expect(isMetricsUser(basic(credentials), 'prometheus', 'with:colon')).toBe(false);
    },
  );
});

describe('isMetricsAddressAllowed', () => {
  it.each([
    ['127.0.0.1', '127.0.0.1'],
    ['127.0.0.1, 10.0.0.100', '::ffff:10.0.0.100'],
    ['::ffff:10.0.0.100', '10.0.0.100'],
    ['172.18.0.0/16', '172.18.4.9'],
    ['::1', '::1'],
  ])('with %j lets %s in', (allowed, address) => {
    expect(isMetricsAddressAllowed(allowed, address)).toBe(true);
  });

  it.each([
    ['127.0.0.1', '10.0.0.100'],
    ['172.18.0.0/16', '172.19.0.1'],
    ['10.0.0.1', '10.0.0.100'],
    ['not-an-address, 10.0.0.0/99, 10.0.0.0/', '10.0.0.100'],
    ['127.0.0.1', undefined],
    ['', '127.0.0.1'],
  ])('with %j keeps %s out', (allowed, address) => {
    expect(isMetricsAddressAllowed(allowed, address)).toBe(false);
  });
});
