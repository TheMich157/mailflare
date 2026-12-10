CREATE TABLE `imap_message_uids` (
	`id` varchar(191) NOT NULL,
	`scope` varchar(191) NOT NULL,
	`message_id` varchar(191) NOT NULL,
	`uid` bigint NOT NULL,
	CONSTRAINT `imap_message_uids_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `imap_message_uids` ADD CONSTRAINT `imap_message_uids_message_id_messages_id_fk` FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX `imap_message_uids_scope_message_idx` ON `imap_message_uids` (`scope`, `message_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `imap_message_uids_scope_uid_idx` ON `imap_message_uids` (`scope`, `uid`);
