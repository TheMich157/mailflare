import { NextResponse } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { domains } from "@/db/schema";
import { requireTeamAdmin, domainOwnerIdsForAdmin } from "@/app/api/accounts/utils";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { canManageDomains, isPrimaryAdmin } from "@/lib/auth/admin";
import { addDomainForUser } from "@/lib/domains/service";
import { getDomainProvisioningError } from "@/lib/domains/errors";

const NO_STORE = { "Cache-Control": "no-store" };

const createSubdomainSchema = z.object({
	department: z
		.string()
		.trim()
		.toLowerCase()
		.min(1)
		.max(32)
		.regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/, "Use lowercase letters, numbers, and hyphens"),
	parentDomainId: z.string().min(1).optional(),
});

/**
 * Ensures a department subdomain (e.g. `hr.clipsyncloud.com`) exists under the
 * company's apex domain, inheriting the parent domain's sending/receiving setup.
 */
export async function POST(request: Request) {
	const access = await requireTeamAdmin(request);
	if (access.error) return access.error;
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403, headers: NO_STORE });
	}
	const actor = access.user!;
	if (!isPrimaryAdmin(actor) && !canManageDomains(actor)) {
		return NextResponse.json({ error: "You do not have permission to provision department subdomains" }, { status: 403, headers: NO_STORE });
	}

	const parsed = createSubdomainSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return NextResponse.json({ error: parsed.error.flatten() }, { status: 400, headers: NO_STORE });
	}

	const db = getDb(access.env);
	const owners = domainOwnerIdsForAdmin(actor);
	const allDomains = await db.select().from(domains).where(inArray(domains.userId, owners));
	if (!allDomains.length) {
		return NextResponse.json({ error: "Add your primary company domain first" }, { status: 400, headers: NO_STORE });
	}

	// Pick explicit parent domain or default to the shortest (apex) domain
	const parent =
		(parsed.data.parentDomainId ? allDomains.find((d) => d.id === parsed.data.parentDomainId) : null) ??
		[...allDomains].sort((a, b) => a.hostname.split(".").length - b.hostname.split(".").length)[0];

	const hostname = `${parsed.data.department}.${parent.hostname}`.toLowerCase();
	const existing = allDomains.find((d) => d.hostname.toLowerCase() === hostname);
	if (existing) {
		return NextResponse.json({ domain: existing, created: false }, { headers: NO_STORE });
	}

	try {
		const result = await addDomainForUser(access.env, parent.userId, hostname, {
			enableRouting: parent.receivingProvider === "cloudflare",
			enableSending: parent.sendingProvider === "cloudflare",
			receivingProvider: parent.receivingProvider,
			sendingProvider: parent.sendingProvider,
		});
		const [fresh] = await db.select().from(domains).where(eq(domains.id, result.domain.id)).limit(1);
		return NextResponse.json({ domain: fresh ?? result.domain, created: true }, { status: 201, headers: NO_STORE });
	} catch (err) {
		const failure = getDomainProvisioningError(err, `Failed to provision ${hostname}`);
		return NextResponse.json({ error: failure.message, code: failure.code }, { status: failure.status, headers: NO_STORE });
	}
}
export const dynamic = "force-dynamic";
