import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { createInstance, deleteInstance, uniqueSuffix } from './client';
import { databaseClient } from './env';

const MIGRATION = 'prisma/postgresql-migrations/20261222200000_remove_api_key_from_bot_sessions/migration.sql';

it('removes the stored key from old bot sessions and keeps the rest of the parameters', async () => {
  const suffix = uniqueSuffix();
  const instance = await createInstance(`migration-${suffix}`);
  const db = databaseClient();
  await db.connect();

  try {
    const parameters = [{ apiKey: 'old-key', plan: 'basic' }, { plan: 'pro' }, null];
    for (const [index, value] of parameters.entries()) {
      await db.query(
        `INSERT INTO "IntegrationSession" (id, "sessionId", "remoteJid", status, "instanceId", "updatedAt", parameters)
         VALUES ($1, 's', 'contact', 'opened', $2, now(), $3)`,
        [`${suffix}-${index}`, instance.id, value === null ? null : JSON.stringify(value)],
      );
    }

    await db.query(readFileSync(MIGRATION, 'utf8'));

    const { rows } = await db.query(
      'SELECT parameters FROM "IntegrationSession" WHERE "instanceId" = $1 ORDER BY id',
      [instance.id],
    );
    expect(rows.map((row) => row.parameters)).toEqual([{ plan: 'basic' }, { plan: 'pro' }, null]);
  } finally {
    await db.end();
    await deleteInstance(instance.name);
  }
});
