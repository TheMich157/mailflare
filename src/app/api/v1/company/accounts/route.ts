import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { authenticateAdminApiKey, canManageAdminAccounts } from "@/lib/api/admin-auth";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { createUserAccountSchema } from "@/lib/validators";
import { createAccountResponse } from "@/app/api/accounts/create";
import { getSessionTokenFromRequestHeaders } from "@/lib/auth/session";
import { consumeStepUpGrant } from "@/lib/auth/webauthn/grants";
import { mintManagedAppPassword, type MintedClientCredential } from "@/lib/company/app-password";

const NO_STORE = { "Cache-Control": "no-store" };

const companyAccountCreateSchema = createUserAccountSchema.extend({
	name: z.string().trim().min(1).max(100).optional(),
	createAppPassword: z.boolean().default(false),
	appPasswordLabel: z.string().trim().min(1).max(80).default("Flectar Mail"),
	stepUpToken: z.string().min(8).max(200).optional(),
});

/**
 * One-step company user provisioning: creates the Mailflare user + primary
 * mailbox + Cloudflare routing rule, and optionally mints a JMAP/DAV app
 * password so the account can be added to Flectar Mail immediately.
 */
export async function POST(request: Request) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "accounts");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
	if (!(await canManageAdminAccounts(env))) {
		return NextResponse.json({ error: "Account management is not enabled" }, { status: 403, headers: NO_STORE });
	}

	const parsed = companyAccountCreateSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return NextResponse.json({ error: parsed.error.flatten() }, { status: 400, headers: NO_STORE });
	}
	if (parsed.data.role === "admin" && !isPrimaryAdmin(auth.user)) {
		return NextResponse.json({ error: "Only the primary admin can create admin accounts" }, { status: 403, headers: NO_STORE });
	}

	const created = await createAccountResponse(env, auth.user, parsed.data);
	if (created.status !== 201) return created;

	const body = (await created.json()) as { account: { id: string; email: string; name: string; role: string; disabled: boolean } };
	if (parsed.data.name && parsed.data.name !== body.account.name) {
		await getDb(env).update(users).set({ name: parsed.data.name }).where(eq(users.id, body.account.id));
		body.account.name = parsed.data.name;
	}

	let jmap: MintedClientCredential | null = null;
	if (parsed.data.createAppPassword && body.account.role !== "admin" && parsed.data.stepUpToken) {
		const sessionToken = getSessionTokenFromRequestHeaders(request);
		if (sessionToken && await consumeStepUpGrant(env, {
			token: parsed.data.stepUpToken,
			userId: auth.userId,
			sessionToken,
			action: "admin.app_password",
			targetUserId: body.account.id,
		})) {
			jmap = await mintManagedAppPassword(env, new URL(request.url).origin, auth.userId, body.account, parsed.data.appPasswordLabel);
		}
	}

	return NextResponse.json({ account: body.account, jmap }, { status: 201, headers: NO_STORE });
}
export const dynamic = "force-dynamic";
