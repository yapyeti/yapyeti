import { createRequire } from 'node:module';

import { Client } from 'minio';
import { describe, expect, it } from 'vitest';

/** The one that the client of S3 loads. See `patches/README.md`. */
const query = createRequire(createRequire(import.meta.url).resolve('minio'))('query-string');

describe('the addresses of S3', () => {
  it('are written as always', async () => {
    const values = { prefix: 'evolution-api/a b/ñ&=+', 'max-keys': 2, empty: '', none: null, missing: undefined };
    expect(query.stringify(values)).toBe('empty=&max-keys=2&none&prefix=evolution-api%2Fa%20b%2F%C3%B1%26%3D%2B');

    const client = new Client({ endPoint: 's3.example.test', accessKey: 'a', secretKey: 'b', region: 'eu-west-1' });
    const name = 'attachment; filename="ñ &.ogg"';
    const url = new URL(
      await client.presignedGetObject('media', 'a b/ñ.ogg', 60, { 'response-content-disposition': name }),
    );
    expect(url.pathname).toBe('/media/a%20b/%C3%B1.ogg');
    expect(url.searchParams.get('response-content-disposition')).toBe(name);
  });

  it('are read as always', () => {
    const { ...values } = query.parse('?prefix=a%20b%2F%C3%B1&plus=a+b&empty=&none&list=1&list=2');
    expect(values).toEqual({ prefix: 'a b/ñ', plus: 'a b', empty: '', none: null, list: ['1', '2'] });
    // What is not well written stays as it came.
    expect(query.parse('a=%E0%A4%A&b=100%').a).toBe('%E0%A4%A');
    expect(query.parse('a=%E0%A4%A&b=100%').b).toBe('100%');
  });
});
