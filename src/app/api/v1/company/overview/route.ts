import { NextResponse } from "next/server";
import { eq, inArray, or } from "drizzle-orm";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { domains, mailboxes, users } from "@/db/schema";
import { authenticateAdminApiKey, canManageAdminAccounts } from "@/lib/api/admin-auth";
import { accountListItemFromUser, domainOwnerIdsForAdmin } from "@/app/api/accounts/utils";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "accounts");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
	if (!(await canManageAdminAccounts(env))) {
		return NextResponse.json({ error: "Account management is not enabled" }, { status: 403, headers: NO_STORE });
	}

	const db = getDb(env);
	const domainOwners = domainOwnerIdsForAdmin(auth.user);

	const [domainRows, userRows, mailboxRows] = await Promise.all([
		db
			.select({
				id: domains.id,
				hostname: domains.hostname,
				status: domains.status,
				sendingProvider: domains.sendingProvider,
				receivingProvider: domains.receivingProvider,
			})
			.from(domains)
			.where(inArray(domains.userId, domainOwners)),
		db
			.select()
			.from(users)
			.where(or(eq(users.id, auth.userId), eq(users.createdByUserId, auth.userId))),
		db
			.select({
				id: mailboxes.id,
				userId: mailboxes.userId,
				domainId: mailboxes.domainId,
				localPart: mailboxes.localPart,
				hostname: domains.hostname,
				displayName: mailboxes.displayName,
				type: mailboxes.type,
				disabled: mailboxes.disabled,
				createdAt: mailboxes.createdAt,
			})
			.from(mailboxes)
			.innerJoin(users, eq(mailboxes.userId, users.id))
			.innerJoin(domains, eq(mailboxes.domainId, domains.id))
			.where(or(eq(users.id, auth.userId), eq(users.createdByUserId, auth.userId))),
	]);

	const mailboxCountByUser = new Map<string, number>();
	for (const mbx of mailboxRows) {
		mailboxCountByUser.set(mbx.userId, (mailboxCountByUser.get(mbx.userId) ?? 0) + 1);
	}

	const origin = (env.APP_URL?.trim() || new URL(request.url).origin).replace(/\/+$/, "");

	return NextResponse.json(
		{
			serverUrl: origin,
			jmapUrl: `${origin}/.well-known/jmap`,
			domains: domainRows,
			accounts: userRows.map((row) => ({
				...accountListItemFromUser(row),
				mailboxCount: mailboxCountByUser.get(row.id) ?? 0,
			})),
			mailboxes: mailboxRows.map((row) => ({
				id: row.id,
				userId: row.userId,
				domainId: row.domainId,
				address: `${row.localPart}@${row.hostname}`,
				localPart: row.localPart,
				hostname: row.hostname,
				displayName: row.displayName,
				type: row.type,
				disabled: row.disabled,
				createdAt: row.createdAt,
			})),
		},
		{ headers: NO_STORE },
	);
}
export const dynamic = "force-dynamic";
