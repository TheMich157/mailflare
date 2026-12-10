import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { messages } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { retryFailedSend } from "@/lib/email/send";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";
import { getSendErrorStatus } from "@/app/api/send/error-utils";

/**
 * Tries a failed delivery again. The provider error is returned to the caller
 * and left on the message when the retry fails too.
 */
export async function POST(
	request: Request,
	{ params }: { params: Promise<{ messageId: string }> },
) {
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { messageId } = await params;
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

	const db = getDb(env);
	const [message] = await db
		.select({ id: messages.id, mailboxId: messages.mailboxId, direction: messages.direction, status: messages.status })
		.from(messages)
		.where(eq(messages.id, messageId))
		.limit(1);
	if (!message?.mailboxId) return NextResponse.json({ error: "Message not found" }, { status: 404 });

	const access = await getMailboxAccessLevel(db, user, message.mailboxId);
	if (!access?.canRead) return NextResponse.json({ error: "Message not found" }, { status: 404 });
	if (!access.canSendAs && !access.canSendOnBehalf) {
		return NextResponse.json({ error: "You cannot send from this mailbox" }, { status: 403 });
	}
	if (message.direction !== "outbound" || message.status !== "failed") {
		return NextResponse.json({ error: "This message cannot be retried" }, { status: 409 });
	}

	try {
		await retryFailedSend(env, message.id);
	} catch (error) {
		const detail = error instanceof Error ? error.message : "Send failed";
		const status = detail === "This message cannot be retried" ? 409 : getSendErrorStatus(detail);
		return NextResponse.json({ error: detail }, { status });
	}
	return NextResponse.json({ ok: true });
}
