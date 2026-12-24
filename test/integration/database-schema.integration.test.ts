// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { databaseClient } from './env';

const db = databaseClient();

beforeAll(() => db.connect());
afterAll(() => db.end());

const indexes = async (table: string) =>
  (await db.query('SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1', [table])).rows as {
    indexname: string;
    indexdef: string;
  }[];

describe('database schema', () => {
  it('stores chat and contact names longer than 100 characters', async () => {
    const { rows } = await db.query(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE (table_name, column_name) IN (('Chat', 'name'), ('Contact', 'pushName'), ('Message', 'pushName'))`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.data_type === 'text')).toBe(true);
  });

  it('indexes Instance by clientName, token and number, without making them unique', async () => {
    const defs = await indexes('Instance');
    for (const column of ['clientName', 'token', 'number']) {
      const index = defs.find((def) => def.indexname === `Instance_${column}_idx`);
      expect(index?.indexdef).toBeDefined();
      expect(index?.indexdef).not.toMatch(/UNIQUE/);
    }
  });

  it('finds the conversation of a chat, and the messages of a conversation, by an index', async () => {
    const plan = async (query: string) =>
      (await db.query(`EXPLAIN ${query}`)).rows.map((row) => row['QUERY PLAN']).join();
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL enable_seqscan = off');
      expect(await plan(`UPDATE "Message" SET "sessionId" = NULL WHERE "sessionId" = 's'`)).toContain(
        'Message_sessionId_idx',
      );
      expect(
        await plan(
          `SELECT id FROM "IntegrationSession" WHERE "instanceId" = 'i' AND "remoteJid" = 'j' ORDER BY "createdAt" DESC LIMIT 1`,
        ),
      ).toContain('IntegrationSession_instanceId_remoteJid_createdAt_idx');
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('keeps the OpenAI credentials unique in each instance, not in the server', async () => {
    const unique = (await indexes('OpenaiCreds')).filter(({ indexdef }) => /UNIQUE/.test(indexdef));
    expect(unique.map(({ indexname }) => indexname).sort()).toEqual([
      'OpenaiCreds_instanceId_apiKey_key',
      'OpenaiCreds_instanceId_name_key',
      'OpenaiCreds_pkey',
    ]);
  });

  it('has no two Message indexes on the same columns', async () => {
    const definitions = (await indexes('Message')).map((def) => def.indexdef.replace(/INDEX \S+ ON/, 'INDEX ON'));
    expect(new Set(definitions).size).toBe(definitions.length);
  });

  it('uses an index for the JSON path filters Prisma sends on the message key', async () => {
    // Same expression Prisma generates for key: { path: ['id'], equals }; planned with the values, as Prisma's
    // unnamed statements are.
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL enable_seqscan = off');
      await db.query('SET LOCAL plan_cache_mode = force_custom_plan');
      await db.query(
        `PREPARE key_path(text, text, jsonb) AS SELECT "id" FROM "Message"
         WHERE ("Message"."instanceId" = $1 AND ("Message"."key"#>ARRAY[$2]::text[])::jsonb::jsonb = $3)`,
      );
      const plan = (await db.query(`EXPLAIN EXECUTE key_path('instance-id', 'id', '"ABC"')`)).rows
        .map((row) => row['QUERY PLAN'])
        .join('\n');
      expect(plan).toMatch(/Message_instanceId_keyIdPath_idx/);
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
