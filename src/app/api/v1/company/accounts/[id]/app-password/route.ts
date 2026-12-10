import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { authenticateAdminApiKey, canManageAdminAccounts } from "@/lib/api/admin-auth";
import { selectAccountById } from "@/app/api/accounts/[id]/utils";
import { getSessionTokenFromRequestHeaders } from "@/lib/auth/session";
import { consumeStepUpGrant } from "@/lib/auth/webauthn/grants";
import { mintManagedAppPassword } from "@/lib/company/app-password";

const NO_STORE = { "Cache-Control": "no-store" };

const bodySchema = z.object({
	label: z.string().trim().min(1).max(80).default("Flectar Mail"),
	stepUpToken: z.string().min(8).max(200),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "accounts");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
	if (!(await canManageAdminAccounts(env))) {
		return NextResponse.json({ error: "Account management is not enabled" }, { status: 403, headers: NO_STORE });
	}

	const { id } = await params;
	const account = await selectAccountById(getDb(env), id);
	if (!account || (account.id !== auth.userId && account.createdByUserId !== auth.userId)) {
		return NextResponse.json({ error: "Account not found" }, { status: 404, headers: NO_STORE });
	}
	if (account.disabled) {
		return NextResponse.json({ error: "Enable the account before issuing an app password" }, { status: 409, headers: NO_STORE });
	}
	if (account.role === "admin" && account.id !== auth.userId) {
		return NextResponse.json({ error: "An admin can only mint their own Flectar Mail key" }, { status: 403, headers: NO_STORE });
	}

	const parsed = bodySchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return NextResponse.json({ error: "Confirm it is you before minting a Flectar Mail key" }, { status: 401, headers: NO_STORE });
	}
	const sessionToken = getSessionTokenFromRequestHeaders(request);
	if (!sessionToken || !(await consumeStepUpGrant(env, {
		token: parsed.data.stepUpToken,
		userId: auth.userId,
		sessionToken,
		action: "admin.app_password",
		targetUserId: account.id,
	}))) {
		return NextResponse.json({ error: "Confirm it is you before minting a Flectar Mail key" }, { status: 401, headers: NO_STORE });
	}
	const jmap = await mintManagedAppPassword(env, new URL(request.url).origin, auth.userId, account, parsed.data.label);
	return NextResponse.json({ jmap }, { status: 201, headers: NO_STORE });
}
export const dynamic = "force-dynamic";
