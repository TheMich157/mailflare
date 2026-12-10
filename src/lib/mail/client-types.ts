import type { UserRole } from "@/lib/auth/types";

/** The mailbox owner behind an app password, shared by IMAP and SMTP submission. */
export type MailClientAccount = {
	userId: string;
	email: string;
	role: UserRole;
	mailboxIds: string[] | null;
};
