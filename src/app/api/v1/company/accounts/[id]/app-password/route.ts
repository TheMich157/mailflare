import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { authenticateAdminApiKey, canManageAdminAccounts } from "@/lib/api/admin-auth";
import { selectAccountById } from "@/app/api/accounts/[id]/utils";
import { mintClientAppPasswordForUser } from "@/lib/company/app-password";

const NO_STORE = { "Cache-Control": "no-store" };

const bodySchema = z.object({
	label: z.string().trim().min(1).max(80).default("Flectar Mail"),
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

	const parsed = bodySchema.safeParse((await request.json().catch(() => ({}))) ?? {});
	const label = parsed.success ? parsed.data.label : "Flectar Mail";
	const jmap = await mintClientAppPasswordForUser(env, new URL(request.url).origin, account, label);
	return NextResponse.json({ jmap }, { status: 201, headers: NO_STORE });
}
export const dynamic = "force-dynamic";
