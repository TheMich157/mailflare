import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getCompanyDomainLockError } from "@/lib/company/company-config";
import { preflightSetupDomain } from "@/lib/domains/preflight";
import { setupDomainSchema } from "@/lib/validators";

export async function POST(request: Request) {
	const env = getEnv();
	await requireUser(env, request);
	const parsed = setupDomainSchema.safeParse(await request.json());
	if (!parsed.success) {
		return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
	}
	const lockError = getCompanyDomainLockError(parsed.data.hostname, env as unknown as Record<string, unknown>);
	if (lockError) {
		return NextResponse.json({ error: lockError }, { status: 403 });
	}

	try {
		return NextResponse.json({ domain: await preflightSetupDomain(env, parsed.data.hostname, { skipDns: parsed.data.skipDns }) });
	} catch (error) {
		const message = error instanceof Error ? error.message : "Domain check failed";
		return NextResponse.json({ error: message }, { status: 502 });
	}
}
