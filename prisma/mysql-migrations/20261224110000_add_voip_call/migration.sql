-- Only adds: the version before ignores it, and goes on working with the table there.
CREATE TABLE `VoipCall` (
  `id` VARCHAR(191) NOT NULL,
  `instanceId` VARCHAR(191) NOT NULL,
  `callId` VARCHAR(64),
  `direction` VARCHAR(10) NOT NULL,
  `peer` VARCHAR(100),
  `peerNumber` VARCHAR(20),
  `ownNumber` VARCHAR(20),
  `status` VARCHAR(20) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL,
  `activeAt` DATETIME(3),
  `endedAt` DATETIME(3),
  `endedBy` VARCHAR(20),
  `endReason` VARCHAR(100),
  `error` VARCHAR(255),
  `recordingFile` VARCHAR(100),
  `transfer` JSON,
  `transferOfId` VARCHAR(36),
  PRIMARY KEY (`id`),
  INDEX `VoipCall_instanceId_createdAt_idx` (`instanceId`, `createdAt`),
  CONSTRAINT `VoipCall_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
