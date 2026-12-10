import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { requireUser } from "@/lib/auth/cookies";
import { requireTeamAdmin } from "@/app/api/accounts/utils";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { isPrimaryAdmin, canManageUsers } from "@/lib/auth/admin";
import { listCompanyDirectory, updateDirectoryMeta } from "@/lib/company/directory";

const NO_STORE = { "Cache-Control": "no-store" };

const patchSchema = z.object({
	entryId: z.string().regex(/^(user|mailbox):[a-zA-Z0-9_-]+$/),
	position: z.string().max(100).optional(),
	discordUsername: z.string().max(64).optional(),
	discordUserId: z.string().max(32).optional(),
	createdAtOverride: z.string().max(32).optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	const user = await requireUser(env, request);
	const q = new URL(request.url).searchParams.get("q") ?? "";
	const entries = await listCompanyDirectory(env, q, {
		includeDiscordIds: isPrimaryAdmin(user) || canManageUsers(user),
	});
	return NextResponse.json({ entries }, { headers: NO_STORE });
}

export async function PATCH(request: Request) {
	const access = await requireTeamAdmin(request);
	if (access.error) return access.error;
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403, headers: NO_STORE });
	}
	const actor = access.user!;
	if (!isPrimaryAdmin(actor) && !canManageUsers(actor)) {
		return NextResponse.json({ error: "You do not have permission to manage directory profiles" }, { status: 403, headers: NO_STORE });
	}

	const parsed = patchSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return NextResponse.json({ error: parsed.error.flatten() }, { status: 400, headers: NO_STORE });
	}

	const updated = await updateDirectoryMeta(access.env, parsed.data.entryId, {
		position: parsed.data.position,
		discordUsername: parsed.data.discordUsername,
		discordUserId: parsed.data.discordUserId,
		createdAtOverride: parsed.data.createdAtOverride,
	});
	return NextResponse.json({ ok: true, entryId: parsed.data.entryId, meta: updated }, { headers: NO_STORE });
}
export const dynamic = "force-dynamic";
