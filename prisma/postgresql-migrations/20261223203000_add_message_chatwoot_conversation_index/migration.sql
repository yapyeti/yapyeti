-- Single statement on purpose: CREATE INDEX CONCURRENTLY cannot run inside the
-- implicit transaction Postgres opens for a multi-statement query.
-- Partial index, not representable in the Prisma schema: only the messages that are in Chatwoot take room in it.
-- Serves the read receipt of the last message of a conversation when an agent answers it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Message_instanceId_chatwootConversationId_idx" ON "Message"("instanceId", "chatwootConversationId", "messageTimestamp") WHERE "chatwootConversationId" IS NOT NULL;
