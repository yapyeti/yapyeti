import { describe, expect, it } from 'vitest';

import { API_URL, databaseClient, GLOBAL_API_KEY } from './env';

// The licensing gate of Evolution API 2.4.0, heartbeat and /license routes are removed.
// Nothing here seeds a license, so a gate that came back would answer 503 LICENSE_REQUIRED.

describe('the API without licensing', () => {
  it('starts with no license stored', async () => {
    const db = databaseClient();
    await db.connect();
    try {
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM "RuntimeConfig" WHERE key = 'api_key'`);
      expect(rows[0].n).toBe(0);
    } finally {
      await db.end();
    }
  });

  it('serves an authenticated route without a license', async () => {
    const res = await fetch(`${API_URL}/instance/fetchInstances`, { headers: { apikey: GLOBAL_API_KEY } });

    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain('LICENSE_REQUIRED');
  });

  it('exposes no /license routes', async () => {
    const res = await fetch(`${API_URL}/license/status`);

    expect(res.status).toBe(404);
  });
});
