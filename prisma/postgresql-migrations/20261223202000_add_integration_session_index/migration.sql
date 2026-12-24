-- Single statement on purpose: CREATE INDEX CONCURRENTLY cannot run inside the
-- implicit transaction Postgres opens for a multi-statement query.
-- Every incoming message looks for the latest bot conversation of its chat.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "IntegrationSession_instanceId_remoteJid_createdAt_idx" ON "IntegrationSession"("instanceId", "remoteJid", "createdAt");
