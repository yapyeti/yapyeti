ALTER TABLE "Instance" ADD COLUMN "sendLimits" JSONB, ADD COLUMN "sendWindow" JSONB, ADD COLUMN "sendRevision" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "sendStop" TEXT;
CREATE TABLE "InboundPeer" (
 "instanceId" TEXT NOT NULL,
 "jid" TEXT NOT NULL,
 PRIMARY KEY ("instanceId","jid"),
 FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
