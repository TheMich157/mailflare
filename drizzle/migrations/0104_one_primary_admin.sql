-- Keep one primary admin before the unique index. An install that already
-- has two (a race the index exists to stop) must still migrate: the earliest
-- active account keeps the flag, and the rest are cleared. The index is new,
-- so the previous release still reads and writes `is_primary_admin`.
UPDATE `users` SET `is_primary_admin` = 0
WHERE `is_primary_admin` = 1
	AND `id` != (
		SELECT `id` FROM `users`
		WHERE `is_primary_admin` = 1
		ORDER BY `disabled` ASC, `created_at` ASC, `id` ASC
		LIMIT 1
	);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_one_primary_admin_idx` ON `users` (`is_primary_admin`) WHERE `is_primary_admin` = 1;
