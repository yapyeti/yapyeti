CREATE TABLE `VoipSetting` (
  `instanceId` VARCHAR(191) NOT NULL,
  `config` JSON NOT NULL,
  `attempts` JSON,
  PRIMARY KEY (`instanceId`),
  CONSTRAINT `VoipSetting_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
