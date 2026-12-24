-- A temporary memory of numbers already checked on WhatsApp. It starts empty and each instance fills its own again.
DROP TABLE IF EXISTS "IsOnWhatsapp";

CREATE TABLE "IsOnWhatsapp" (
    "instanceId" TEXT NOT NULL,
    "jid" VARCHAR(100) NOT NULL,
    "remoteJid" VARCHAR(100) NOT NULL,
    "updatedAt" TIMESTAMP NOT NULL,

    CONSTRAINT "IsOnWhatsapp_pkey" PRIMARY KEY ("instanceId", "jid")
);

CREATE INDEX "IsOnWhatsapp_updatedAt_idx" ON "IsOnWhatsapp"("updatedAt");

ALTER TABLE "IsOnWhatsapp" ADD CONSTRAINT "IsOnWhatsapp_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
