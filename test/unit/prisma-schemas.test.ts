// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Model = { fields: string[]; uniques: string[] };

/** Fields and unique keys of each model, without the types, which change with the database. */
const models = (file: string) => {
  const found: Record<string, Model> = {};
  for (const [, name, body] of readFileSync(`prisma/${file}`, 'utf8').matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) {
    const lines = body.split('\n').map((line) => line.replace(/\/\/.*/, '').trim());
    const fields = lines.filter((line) => /^\w/.test(line));
    found[name] = {
      fields: fields.map((line) => line.split(/\s+/)[0]).sort(),
      uniques: [
        ...fields.filter((line) => /@unique\b/.test(line)).map((line) => line.split(/\s+/)[0]),
        ...lines.flatMap((line) => line.match(/^@@unique\(\[(.*?)\]/)?.[1] ?? []),
      ].sort(),
    };
  }
  return found;
};

describe('the schemas of the three databases', () => {
  // psql_bouncer runs the migrations of postgresql and the same code.
  it('are the same one in postgresql and psql_bouncer', () => {
    const lines = (file: string) =>
      readFileSync(`prisma/${file}`, 'utf8')
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
    expect(lines('psql_bouncer-schema.prisma')).toEqual(lines('postgresql-schema.prisma'));
  });

  it('have the same models, fields and unique keys in postgresql and mysql', () => {
    expect(Object.keys(models('postgresql-schema.prisma')).length).toBeGreaterThan(30);
    const mysql = models('mysql-schema.prisma');
    // Left over from an old version: it can be empty and no code reads it.
    mysql.Message.fields = mysql.Message.fields.filter((field) => field !== 'typebotSessionId');
    expect(mysql).toEqual(models('postgresql-schema.prisma'));
  });
});

describe('Instance indexes', () => {
  // Created by migration 20260527000000_add_index_instance_client_name_token_number; declared here so that
  // prisma migrate dev does not generate a migration dropping them.
  it.each(['postgresql-schema.prisma', 'psql_bouncer-schema.prisma', 'mysql-schema.prisma'])(
    'declares the clientName, token and number indexes in %s',
    (file) => {
      const schema = readFileSync(`prisma/${file}`, 'utf8');
      const model = schema.slice(schema.indexOf('model Instance {'));
      const block = model.slice(0, model.indexOf('\n}'));
      for (const column of ['clientName', 'token', 'number']) expect(block).toContain(`@@index([${column}])`);
    },
  );
});

describe('the webhook secret of an instance', () => {
  it.each(['postgresql', 'psql_bouncer', 'mysql'])('is a column that can be empty in %s', (provider) => {
    const schema = readFileSync(`prisma/${provider}-schema.prisma`, 'utf8');
    const model = schema.slice(schema.indexOf('model Instance {'));
    expect(model.slice(0, model.indexOf('\n}'))).toMatch(/webhookSecret +String\? +@db\.VarChar\(64\)/);
  });
});
