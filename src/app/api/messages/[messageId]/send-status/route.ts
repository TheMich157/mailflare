import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { messages, outboundJobs } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { isOthersDraft } from "@/lib/email/draft-access";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";

/**
 * Lightweight delivery status for the compose toast. It returns the message status
 * and, when delivery failed, the provider error. It does not load the body.
 */
export async function GET(
	request: Request,
	{ params }: { params: Promise<{ messageId: string }> },
) {
	const { messageId } = await params;
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

	const db = getDb(env);
	const [message] = await db
		.select({ mailboxId: messages.mailboxId, userId: messages.userId, status: messages.status, privateDraft: messages.privateDraft })
		.from(messages)
		.where(eq(messages.id, messageId))
		.limit(1);
	if (!message?.mailboxId || isOthersDraft(message, user.id)) return NextResponse.json({ error: "Message not found" }, { status: 404 });

	const access = await getMailboxAccessLevel(db, user, message.mailboxId);
	if (!access?.canRead) return NextResponse.json({ error: "Message not found" }, { status: 404 });

	let error: string | null = null;
	if (message.status === "failed") {
		const [job] = await db
			.select({ error: outboundJobs.error })
			.from(outboundJobs)
			.where(eq(outboundJobs.messageId, messageId))
			.orderBy(desc(outboundJobs.updatedAt))
			.limit(1);
		error = job?.error ?? null;
	}

	return NextResponse.json({ status: message.status, error }, { headers: { "Cache-Control": "no-store" } });
}
