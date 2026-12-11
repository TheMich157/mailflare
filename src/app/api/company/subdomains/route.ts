import { NextResponse } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { domains } from "@/db/schema";
import { requireTeamAdmin, domainOwnerIdsForAdmin } from "@/app/api/accounts/utils";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { canManageDomains, canManageUsers, isPrimaryAdmin } from "@/lib/auth/admin";
import { addDomainForUser } from "@/lib/domains/service";
import { isApexHostname } from "@/lib/company/domain-policy";

const NO_STORE = { "Cache-Control": "no-store" };

const createSubdomainSchema = z.object({
	department: z
		.string()
		.trim()
		.toLowerCase()
		.refine((val) => val === "hr", {
			message: "Only the hr subdomain is supported. Other departments use name.<department>@<domain>.",
		}),
	parentDomainId: z.string().min(1).optional(),
});

/**
 * Ensures a department subdomain (e.g. `hr.clipsyncloud.com`) exists under the
 * company's apex domain. Attempts automatic Cloudflare provisioning first, and
 * falls back cleanly to a manual-DNS active subdomain record if the Cloudflare
 * plan does not support subdomain Email Routing.
 */
export async function POST(request: Request) {
	const access = await requireTeamAdmin(request);
	if (access.error) return access.error;
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403, headers: NO_STORE });
	}
	const actor = access.user!;
	if (!isPrimaryAdmin(actor) && !canManageDomains(actor) && !canManageUsers(actor)) {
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

	// Pick explicit parent apex domain, or default to the company's apex domain.
	const parent =
		(parsed.data.parentDomainId ? allDomains.find((d) => d.id === parsed.data.parentDomainId && isApexHostname(d.hostname)) : null) ??
		allDomains.find((d) => isApexHostname(d.hostname)) ??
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
		return NextResponse.json({ domain: fresh ?? result.domain, created: true, dnsAutoProvisioned: true }, { status: 201, headers: NO_STORE });
	} catch (cfError) {
		console.warn(`Subdomain Cloudflare auto-provisioning failed for ${hostname}, falling back to manual DNS:`, cfError);
		try {
			const fallback = await addDomainForUser(access.env, parent.userId, hostname, {
				skipDns: true,
			});
			// Activate immediately so accounts and mailboxes can be created on the subdomain right away.
			await db
				.update(domains)
				.set({
					status: "active",
					sendingProvider: parent.sendingProvider === "resend" || parent.sendingProvider === "ses" ? parent.sendingProvider : "none",
					receivingProvider: parent.receivingProvider === "resend" || parent.receivingProvider === "ses" ? parent.receivingProvider : "none",
				})
				.where(eq(domains.id, fallback.domain.id));
			const [fresh] = await db.select().from(domains).where(eq(domains.id, fallback.domain.id)).limit(1);
			return NextResponse.json({ domain: fresh ?? fallback.domain, created: true, dnsAutoProvisioned: false }, { status: 201, headers: NO_STORE });
		} catch (fallbackErr) {
			return NextResponse.json(
				{ error: fallbackErr instanceof Error ? fallbackErr.message : `Failed to create subdomain ${hostname}` },
				{ status: 502, headers: NO_STORE },
			);
		}
	}
}
export const dynamic = "force-dynamic";
