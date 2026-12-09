import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { authenticateAdminApiKey, canManageAdminAccounts } from "@/lib/api/admin-auth";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { deleteUserSessions } from "@/lib/auth/session";
import { selectAccountById, updateAccountCredentials } from "@/app/api/accounts/[id]/utils";

const NO_STORE = { "Cache-Control": "no-store" };

const patchSchema = z.object({
	name: z.string().trim().min(1).max(100).optional(),
	role: z.enum(["admin", "user"]).optional(),
	disabled: z.boolean().optional(),
	password: z.string().min(8).max(128).optional(),
});

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "accounts");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
	if (!(await canManageAdminAccounts(env))) {
		return NextResponse.json({ error: "Account management is not enabled" }, { status: 403, headers: NO_STORE });
	}

	const { id } = await params;
	const db = getDb(env);
	const account = await selectAccountById(db, id);
	if (!account || (account.id !== auth.userId && account.createdByUserId !== auth.userId)) {
		return NextResponse.json({ error: "Account not found" }, { status: 404, headers: NO_STORE });
	}

	const parsed = patchSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return NextResponse.json({ error: parsed.error.flatten() }, { status: 400, headers: NO_STORE });
	}

	if (!isPrimaryAdmin(auth.user) && (account.isPrimaryAdmin || account.role === "admin" || (parsed.data.role && parsed.data.role !== account.role))) {
		return NextResponse.json({ error: "Only the primary admin can manage admin accounts" }, { status: 403, headers: NO_STORE });
	}

	if (parsed.data.name || parsed.data.password) {
		await updateAccountCredentials(db, id, {
			name: parsed.data.name ?? account.name,
			password: parsed.data.password ?? null,
		});
		if (parsed.data.password) {
			await deleteUserSessions(env, id);
		}
	}

	const nextDisabled = account.isPrimaryAdmin ? false : (parsed.data.disabled ?? account.disabled);
	const nextRole = account.isPrimaryAdmin ? "admin" : (parsed.data.role ?? account.role);
	await db.update(users).set({ disabled: nextDisabled, role: nextRole }).where(eq(users.id, id));
	if (nextDisabled) {
		await deleteUserSessions(env, id);
	}

	return NextResponse.json(
		{
			ok: true,
			account: {
				id: account.id,
				email: account.email,
				name: parsed.data.name ?? account.name,
				role: nextRole,
				disabled: nextDisabled,
			},
		},
		{ headers: NO_STORE },
	);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "accounts");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
	if (!(await canManageAdminAccounts(env))) {
		return NextResponse.json({ error: "Account management is not enabled" }, { status: 403, headers: NO_STORE });
	}

	const { id } = await params;
	const db = getDb(env);
	const account = await selectAccountById(db, id);
	if (!account || account.createdByUserId !== auth.userId) {
		return NextResponse.json({ error: "Account not found" }, { status: 404, headers: NO_STORE });
	}
	if (account.isPrimaryAdmin || account.id === auth.userId) {
		return NextResponse.json({ error: "Cannot delete the primary or current admin account" }, { status: 403, headers: NO_STORE });
	}

	await deleteUserSessions(env, id);
	await db.delete(users).where(eq(users.id, id));
	return NextResponse.json({ ok: true, id }, { headers: NO_STORE });
}
export const dynamic = "force-dynamic";
