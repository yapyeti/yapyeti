// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { Prisma } from '@prisma/client';
import { postgresSchemaFrom, postgresTable } from '@utils/postgresSchema';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('postgresSchemaFrom', () => {
  it('reads the schema query parameter', () => {
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution?schema=evolution_api')).toBe('evolution_api');
  });

  it('reads it next to other parameters', () => {
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution?sslmode=require&schema=tenant_a')).toBe(
      'tenant_a',
    );
  });

  it('returns undefined without a schema parameter, so the adapter keeps its default', () => {
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution')).toBeUndefined();
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution?schema=')).toBeUndefined();
  });

  it('returns undefined for a value that is not a URL', () => {
    expect(postgresSchemaFrom('not a url')).toBeUndefined();
  });
});

describe('postgresTable', () => {
  const inSchema = (uri: string) => {
    vi.stubEnv('DATABASE_CONNECTION_URI', uri);
    return postgresTable('Message').sql;
  };
  afterEach(() => void vi.unstubAllEnvs());

  it('names the table inside the schema of the address, whatever its characters', () => {
    expect(inSchema('postgresql://db/evolution?schema=evolution_api')).toBe('"evolution_api"."Message"');
    expect(inSchema('postgresql://db/evolution?schema=a%22%3B%20b')).toBe('"a""; b"."Message"');
  });

  it('leaves the table alone without a schema', () => {
    expect(inSchema('postgresql://db/evolution')).toBe('"Message"');
  });

  it('is used by every PostgreSQL query written by hand', () => {
    const models = Object.keys(Prisma.ModelName).join('|');
    const loose = new RegExp(`\\b(FROM|JOIN|INTO|UPDATE|ONLY|USING|TRUNCATE)\\s+("\\w+"\\.)?"(${models})"`, 'i');
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));

    expect(files.filter((file) => loose.test(readFileSync(join('src', file), 'utf8')))).toEqual([]);
  });
});
