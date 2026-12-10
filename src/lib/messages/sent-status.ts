/** Statuses listed in Sent. A failed delivery stays there with its error, instead of disappearing. */
export const SENT_FOLDER_STATUSES = ["sent", "failed"] as const;

export function isSentFolderStatus(status: string | null | undefined): boolean {
	return status === "sent" || status === "failed";
}
