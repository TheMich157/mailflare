import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { authenticateClientAccountPassword } from "@/lib/auth/client-password-auth";
import { allowMailClientAuth } from "@/lib/mail/client-auth-limit";
import { mintClientAppPasswordForUser } from "@/lib/company/app-password";
import { getCompanyEmailSignInError } from "@/lib/company/company-config";
import { publicJmapOrigin } from "@/lib/jmap/public-origin";

const NO_STORE = { "Cache-Control": "no-store" };

const clientTokenRequestSchema = z.object({
	email: z.string().trim().email().max(254),
	password: z.string().min(1).max(256),
	label: z.string().trim().min(1).max(80).optional(),
});

/**
 * Allows desktop mail clients (such as Flectar Mail) to sign in with the user's
 * normal email and webmail password and immediately receive a scoped device
 * JMAP/IMAP/SMTP token.
 */
export async function POST(request: Request) {
	const env = getEnv();
	const parsed = clientTokenRequestSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return NextResponse.json({ error: "Enter your email address and password" }, { status: 400, headers: NO_STORE });
	}

	const email = parsed.data.email.toLowerCase();
	const companyEmailError = getCompanyEmailSignInError(email, env as unknown as Record<string, unknown>);
	if (companyEmailError) {
		return NextResponse.json({ error: companyEmailError }, { status: 403, headers: NO_STORE });
	}
	if (!(await allowMailClientAuth(env, email))) {
		return NextResponse.json({ error: "Too many sign-in attempts. Wait a minute and try again." }, { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } });
	}

	const auth = await authenticateClientAccountPassword(env, {
		email,
		password: parsed.data.password,
	});
	if (!auth) {
		return NextResponse.json({ error: "Invalid email or password" }, { status: 401, headers: NO_STORE });
	}

	const origin = publicJmapOrigin(request, env.APP_URL);
	const minted = await mintClientAppPasswordForUser(
		env,
		origin,
		{ id: auth.user.id, email: auth.user.email },
		parsed.data.label ?? "ClipSync Mail Desktop",
	);

	return NextResponse.json(
		{
			id: minted.id,
			name: minted.name,
			email: minted.email,
			sessionUrl: minted.sessionUrl,
			appPassword: minted.appPassword,
			protocols: minted.protocols,
		},
		{ status: 200, headers: NO_STORE },
	);
}

export const dynamic = "force-dynamic";
