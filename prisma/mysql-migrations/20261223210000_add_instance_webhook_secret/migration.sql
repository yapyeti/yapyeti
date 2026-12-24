-- Null keeps the common secret working for an instance until it gets one of its own. Only its hash is stored.
ALTER TABLE `Instance` ADD COLUMN `webhookSecret` VARCHAR(64);
