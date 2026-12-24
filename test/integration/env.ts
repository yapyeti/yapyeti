// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { postgresSchemaFrom } from '@utils/postgresSchema';
import pg from 'pg';

// Shared between the global setup (which boots the API) and the tests (which call it).
// This one and the next seven. Below 32768, where Linux starts taking ports for outgoing connections: any connection
// open at that moment could hold one of them.
export const API_PORT = Number(process.env.EVOLU8_API_PORT ?? 28080);
export const API_URL = `http://127.0.0.1:${API_PORT}`;
export const GLOBAL_API_KEY = 'evolu8-integration-global-key';
// The schema of docker-compose.yaml and .env.example. With `public`, a query without its schema goes unnoticed.
export const DATABASE_URI = (process.env.DATABASE_CONNECTION_URI ??=
  'postgresql://evo:evo@localhost:55432/evolution?schema=evolution_api');

/** A connection of the test itself. `pg` ignores the schema of the address. */
export function databaseClient(uri = DATABASE_URI) {
  const schema = postgresSchemaFrom(uri) ?? 'public';
  return new pg.Client({ connectionString: uri, options: `-c search_path="${schema.replace(/ /g, '\\ ')}"` });
}
export const REDIS_URI = process.env.CACHE_REDIS_URI ?? 'redis://localhost:56379';
export const CORS_ALLOWED_ORIGIN = 'https://manager.example.test';

// Only for this suite: it signs the incoming webhooks of the tests.
export const WEBHOOK_TEST_SECRET = ['webhook', 'integration', 'suite'].join('-');
