CREATE TABLE "VoipSetting" (
  "instanceId" TEXT NOT NULL,
  "config" JSONB NOT NULL,
  "attempts" JSONB,
  PRIMARY KEY ("instanceId"),
  CONSTRAINT "VoipSetting_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
