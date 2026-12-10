ALTER TABLE `users` ADD COLUMN `primary_admin_slot` tinyint AS (CASE WHEN `is_primary_admin` THEN 1 ELSE NULL END) STORED;
--> statement-breakpoint
CREATE UNIQUE INDEX `users_one_primary_admin_idx` ON `users` (`primary_admin_slot`);
