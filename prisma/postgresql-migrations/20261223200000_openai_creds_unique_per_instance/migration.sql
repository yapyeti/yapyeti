-- The name and the key of the credentials were unique in the whole server, so two instances could not use the same ones.
DROP INDEX IF EXISTS "OpenaiCreds_name_key";
DROP INDEX IF EXISTS "OpenaiCreds_apiKey_key";

CREATE UNIQUE INDEX "OpenaiCreds_instanceId_name_key" ON "OpenaiCreds"("instanceId", "name");
CREATE UNIQUE INDEX "OpenaiCreds_instanceId_apiKey_key" ON "OpenaiCreds"("instanceId", "apiKey");
