-- Null keeps what an instance had: the connector of the server, and the default limits (nobody can be called).
ALTER TABLE `VoipSetting`
  ADD COLUMN `connector` JSON,
  ADD COLUMN `limits` JSON,
  ADD COLUMN `calls` JSON;
