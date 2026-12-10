CREATE TABLE `imap_message_uids` (
	`id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`message_id` text NOT NULL,
	`uid` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `imap_message_uids_scope_message_idx` ON `imap_message_uids` (`scope`, `message_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `imap_message_uids_scope_uid_idx` ON `imap_message_uids` (`scope`, `uid`);
