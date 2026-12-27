import { describe, expect, it } from 'vitest';

import { assertBenchTarget } from './lib/target.mjs';

describe('where the load may go', () => {
  it.each(['http://127.0.0.1:8080', 'http://localhost', 'http://localhost:18090', 'http://api:8080', 'http://sink:8080'])(
    'allows %s',
    (url) => expect(assertBenchTarget(url)).toBe(url),
  );

  it.each([
    'https://example.com',
    'http://10.0.0.5:8080',
    'http://0.0.0.0:8080',
    'http://127.0.0.1.example.com',
    'http://localhost.example.com:8080',
    'http://localhost@example.com',
    'http://localhost:80@example.com',
    'http://api.example.com',
    'http://localhost:8080/../x',
    'http://localhost:8080\n.example.com',
    'http://LOCALHOST',
    'https://web.whatsapp.com',
    '',
    undefined,
  ])('refuses %j', (url) => expect(() => assertBenchTarget(url as string)).toThrow('Refusing to load'));
});
