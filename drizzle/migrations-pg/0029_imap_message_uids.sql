CREATE TABLE "imap_message_uids" (
	"id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"message_id" text NOT NULL,
	"uid" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "imap_message_uids" ADD CONSTRAINT "imap_message_uids_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "imap_message_uids_scope_message_idx" ON "imap_message_uids" ("scope", "message_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "imap_message_uids_scope_uid_idx" ON "imap_message_uids" ("scope", "uid");
