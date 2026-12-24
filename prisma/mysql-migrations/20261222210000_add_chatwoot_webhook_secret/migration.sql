-- Null keeps an inbox that is already connected working until its secret is generated.
ALTER TABLE `Chatwoot` ADD COLUMN `webhookSecret` VARCHAR(100);
