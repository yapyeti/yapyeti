-- Only adds: the version before ignores them, and goes on working with the tables there.
CREATE TABLE "JoinRule" (
  "instanceId" TEXT NOT NULL,
  "config" JSONB NOT NULL,
  "stopped" VARCHAR(255),
  CONSTRAINT "JoinRule_pkey" PRIMARY KEY ("instanceId"),
  CONSTRAINT "JoinRule_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "JoinDecision" (
  "id" TEXT NOT NULL,
  "instanceId" TEXT NOT NULL,
  "groupJid" VARCHAR(100) NOT NULL,
  "person" VARCHAR(100) NOT NULL,
  "decision" VARCHAR(20) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JoinDecision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "JoinDecision_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "JoinDecision_instanceId_groupJid_person_key"
  ON "JoinDecision"("instanceId", "groupJid", "person");
CREATE INDEX "JoinDecision_instanceId_createdAt_idx" ON "JoinDecision"("instanceId", "createdAt");
