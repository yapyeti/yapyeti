-- Only adds: the version before ignores it, and goes on working with the table there.
CREATE TABLE "VoipCall" (
  "id" TEXT NOT NULL,
  "instanceId" TEXT NOT NULL,
  "callId" VARCHAR(64),
  "direction" VARCHAR(10) NOT NULL,
  "peer" VARCHAR(100),
  "peerNumber" VARCHAR(20),
  "ownNumber" VARCHAR(20),
  "status" VARCHAR(20) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "activeAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "endedBy" VARCHAR(20),
  "endReason" VARCHAR(100),
  "error" VARCHAR(255),
  "recordingFile" VARCHAR(100),
  "transfer" JSONB,
  "transferOfId" VARCHAR(36),
  CONSTRAINT "VoipCall_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "VoipCall_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "VoipCall_instanceId_createdAt_idx" ON "VoipCall"("instanceId", "createdAt");
