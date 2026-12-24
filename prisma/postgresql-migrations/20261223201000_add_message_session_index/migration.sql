-- Single statement on purpose: CREATE INDEX CONCURRENTLY cannot run inside the
-- implicit transaction Postgres opens for a multi-statement query.
-- Deleting a bot conversation clears Message.sessionId, and was scanning the whole table for it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Message_sessionId_idx" ON "Message"("sessionId");
