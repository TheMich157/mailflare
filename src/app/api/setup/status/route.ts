import { NextResponse } from "next/server";
import { hasAdminAccount } from "@/lib/auth/setup";
import { getEnv } from "@/lib/cloudflare";
import { getPrimaryDomain } from "@/lib/user";

export async function GET() {
	const env = getEnv();
	try {
		const adminAccountExists = await hasAdminAccount(env);
		if (adminAccountExists) {
			return NextResponse.json({ ready: true }, { headers: { "Cache-Control": "no-store" } });
		}
		const domain = await getPrimaryDomain(env);
		return NextResponse.json({
			ready: false,
			hasAdminAccount: false,
			hasPrimaryDomain: !!domain,
			primaryDomain: domain
				? { hostname: domain.hostname, sendingRequested: domain.sendingRequested }
				: null,
		}, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : "Could not load setup status";
		return NextResponse.json({ error: message }, { status: 500 });
	}
}
