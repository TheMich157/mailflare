import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireTeamAdmin } from "@/app/api/accounts/utils";
import { selectAccountById } from "@/app/api/accounts/[id]/utils";
import { canManageUserAccount, canManageUsers, isPrimaryAdmin } from "@/lib/auth/admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getSessionTokenFromRequestHeaders } from "@/lib/auth/session";
import { consumeStepUpGrant } from "@/lib/auth/webauthn/grants";
import { mintManagedAppPassword } from "@/lib/company/app-password";
import { authError } from "@/lib/http/auth-error";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const access = await requireTeamAdmin(request);
	if (access.error) return access.error;
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403, headers: NO_STORE });
	}
	const actor = access.user!;
	if (!isPrimaryAdmin(actor) && !canManageUsers(actor)) {
		return NextResponse.json({ error: "You do not have permission to manage users" }, { status: 403, headers: NO_STORE });
	}

	const { id } = await params;
	const account = await selectAccountById(getDb(access.env), id);
	if (!account || account.deletedAt) {
		return NextResponse.json({ error: "Account not found" }, { status: 404, headers: NO_STORE });
	}
	if (account.id !== actor.id && !canManageUserAccount(actor, account)) {
		return NextResponse.json({ error: "Only the primary admin can manage admin accounts" }, { status: 403, headers: NO_STORE });
	}
	if (account.disabled) {
		return NextResponse.json({ error: "Enable the account before generating a desktop key" }, { status: 409, headers: NO_STORE });
	}
	if (account.role === "admin" && account.id !== actor.id) {
		return NextResponse.json({ error: "An admin can only mint their own ClipSync Mail desktop key" }, { status: 403, headers: NO_STORE });
	}
	const parsed = z.object({ stepUpToken: z.string().min(8).max(200) }).safeParse(await request.json().catch(() => null));
	const sessionToken = getSessionTokenFromRequestHeaders(request);
	if (!parsed.success || !sessionToken || !(await consumeStepUpGrant(access.env, {
		token: parsed.data.stepUpToken,
		userId: actor.id,
		sessionToken,
		action: "admin.app_password",
		targetUserId: account.id,
	}))) {
		return authError("verification_required", 401);
	}

	const jmap = await mintManagedAppPassword(access.env, new URL(request.url).origin, actor.id, account, "ClipSync Mail Desktop");
	return NextResponse.json({ jmap }, { status: 201, headers: NO_STORE });
}
export const dynamic = "force-dynamic";
