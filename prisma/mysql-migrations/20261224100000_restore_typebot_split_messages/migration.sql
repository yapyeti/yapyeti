-- Migration 20250918183910 dropped them by mistake, and no Typebot bot could be created since then.
-- Whoever added them by hand to go on already has them.
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'Typebot' AND column_name = 'splitMessages') = 0,
  'ALTER TABLE `Typebot` ADD COLUMN `splitMessages` BOOLEAN NULL DEFAULT false',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'Typebot' AND column_name = 'timePerChar') = 0,
  'ALTER TABLE `Typebot` ADD COLUMN `timePerChar` INTEGER NULL DEFAULT 50',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'TypebotSetting' AND column_name = 'splitMessages') = 0,
  'ALTER TABLE `TypebotSetting` ADD COLUMN `splitMessages` BOOLEAN NULL DEFAULT false',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'TypebotSetting' AND column_name = 'timePerChar') = 0,
  'ALTER TABLE `TypebotSetting` ADD COLUMN `timePerChar` INTEGER NULL DEFAULT 50',
  'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
