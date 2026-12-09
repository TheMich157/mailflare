import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireTeamAdmin } from "@/app/api/accounts/utils";
import { selectAccountById } from "@/app/api/accounts/[id]/utils";
import { canManageUserAccount, canManageUsers, isPrimaryAdmin } from "@/lib/auth/admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { mintClientAppPasswordForUser } from "@/lib/company/app-password";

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
		return NextResponse.json({ error: "Enable the account before generating a Flectar Mail key" }, { status: 409, headers: NO_STORE });
	}

	const jmap = await mintClientAppPasswordForUser(access.env, new URL(request.url).origin, account, "Flectar Mail");
	return NextResponse.json({ jmap }, { status: 201, headers: NO_STORE });
}
export const dynamic = "force-dynamic";
