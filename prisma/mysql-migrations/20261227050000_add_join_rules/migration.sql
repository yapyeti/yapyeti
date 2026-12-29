-- Only adds: the version before ignores them, and goes on working with the tables there.
CREATE TABLE `JoinRule` (
  `instanceId` VARCHAR(191) NOT NULL,
  `config` JSON NOT NULL,
  `stopped` VARCHAR(255),
  PRIMARY KEY (`instanceId`),
  CONSTRAINT `JoinRule_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `JoinDecision` (
  `id` VARCHAR(191) NOT NULL,
  `instanceId` VARCHAR(191) NOT NULL,
  `groupJid` VARCHAR(100) NOT NULL,
  `person` VARCHAR(100) NOT NULL,
  `decision` VARCHAR(20) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `JoinDecision_instanceId_groupJid_person_key` (`instanceId`, `groupJid`, `person`),
  INDEX `JoinDecision_instanceId_createdAt_idx` (`instanceId`, `createdAt`),
  CONSTRAINT `JoinDecision_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
