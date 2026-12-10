CREATE UNIQUE INDEX `users_one_primary_admin_idx` ON `users` (`is_primary_admin`) WHERE `is_primary_admin` = 1;
