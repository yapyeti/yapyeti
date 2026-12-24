-- Finds the messages of a chat, its last one and a message by its id without reading the JSON of all of them.
-- Only MySQL 8.0.13 and later can index an expression. The others, and MariaDB, skip what is inside the comment and stay
-- without the indexes: the queries work without them.
-- MySQL keeps each index as soon as it is created: when this is cut half way, the next try only creates what is missing.
SET @can_index := 0 /*!80013 + 1 */;

SET @sql := IF(@can_index AND (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'Message' AND index_name = 'Message_instanceId_remoteJid_messageTimestamp_idx') = 0,
  'CREATE INDEX `Message_instanceId_remoteJid_messageTimestamp_idx`
    ON `Message`(`instanceId`, (LEFT(JSON_UNQUOTE(JSON_EXTRACT(`key`, ''$.remoteJid'')), 191)), `messageTimestamp`)', 'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(@can_index AND (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'Message' AND index_name = 'Message_instanceId_keyId_idx') = 0,
  'CREATE INDEX `Message_instanceId_keyId_idx`
    ON `Message`(`instanceId`, (LEFT(JSON_UNQUOTE(JSON_EXTRACT(`key`, ''$.id'')), 191)))', 'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
