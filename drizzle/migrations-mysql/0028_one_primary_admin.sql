-- Keep one primary admin before the generated column's unique index.
UPDATE `users` SET `is_primary_admin` = 0
WHERE `is_primary_admin` = 1
	AND `id` <> (
		SELECT `id` FROM (
			SELECT `id` FROM `users`
			WHERE `is_primary_admin` = 1
			ORDER BY `disabled` ASC, `created_at` ASC, `id` ASC
			LIMIT 1
		) AS `kept`
	);
--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `primary_admin_slot` tinyint AS (CASE WHEN `is_primary_admin` THEN 1 ELSE NULL END) STORED;
--> statement-breakpoint
CREATE UNIQUE INDEX `users_one_primary_admin_idx` ON `users` (`primary_admin_slot`);
