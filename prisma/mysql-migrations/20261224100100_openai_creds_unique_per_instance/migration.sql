-- The name and the key of the credentials were unique in the whole server, so two instances could not use the same ones.
-- MySQL keeps each change as soon as it is made: when this is cut half way, the next try only makes what is missing.
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'OpenaiCreds' AND index_name = 'OpenaiCreds_instanceId_name_key') = 0,
  'CREATE UNIQUE INDEX `OpenaiCreds_instanceId_name_key` ON `OpenaiCreds`(`instanceId`, `name`)',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'OpenaiCreds' AND index_name = 'OpenaiCreds_instanceId_apiKey_key') = 0,
  'CREATE UNIQUE INDEX `OpenaiCreds_instanceId_apiKey_key` ON `OpenaiCreds`(`instanceId`, `apiKey`)',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'OpenaiCreds' AND index_name = 'OpenaiCreds_name_key') > 0,
  'DROP INDEX `OpenaiCreds_name_key` ON `OpenaiCreds`',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'OpenaiCreds' AND index_name = 'OpenaiCreds_apiKey_key') > 0,
  'DROP INDEX `OpenaiCreds_apiKey_key` ON `OpenaiCreds`',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
