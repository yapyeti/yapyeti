-- A temporary memory of numbers already checked on WhatsApp. It starts empty and each instance fills its own again.
DROP TABLE IF EXISTS `IsOnWhatsapp`;

CREATE TABLE `IsOnWhatsapp` (
    `instanceId` VARCHAR(191) NOT NULL,
    `jid` VARCHAR(100) NOT NULL,
    `remoteJid` VARCHAR(100) NOT NULL,
    `updatedAt` TIMESTAMP NOT NULL,

    INDEX `IsOnWhatsapp_updatedAt_idx`(`updatedAt`),
    PRIMARY KEY (`instanceId`, `jid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `IsOnWhatsapp` ADD CONSTRAINT `IsOnWhatsapp_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
