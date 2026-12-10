import { newId } from "@/lib/ids";
import { getClientIp } from "@/lib/auth/client-ip";

type TurnstileResponse = {
	success: boolean;
	"error-codes"?: string[];
};

function configured(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/** The public site key, from the request env or the process environment. */
export function turnstileSiteKey(env: object = process.env): string {
	const record = env as Record<string, unknown>;
	const own = record.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
	return configured(typeof own === "string" ? own : process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
}

export function turnstileSecret(env: object = process.env): string {
	const record = env as Record<string, unknown>;
	const own = record.TURNSTILE_SECRET_KEY;
	return configured(typeof own === "string" ? own : process.env.TURNSTILE_SECRET_KEY);
}

/**
 * Captcha is required only when a site key is configured. With neither key
 * set, sign-in stays open: production on Railway has no Turnstile secret, and
 * refusing every login there would lock the instance out.
 */
export function turnstileRequired(env: object = process.env): boolean {
	return turnstileSiteKey(env).length > 0;
}

/** Logged once at process start. A missing pair is a warning; a site key without a secret is an error. */
export function warnTurnstileConfiguration(env: object = process.env): void {
	const siteKey = turnstileSiteKey(env);
	const secret = turnstileSecret(env);
	if (!siteKey && !secret) {
		console.warn("Turnstile is disabled: neither NEXT_PUBLIC_TURNSTILE_SITE_KEY nor TURNSTILE_SECRET_KEY is set. Login and registration do not require a captcha. Set both, and rebuild the image so the widget is included, before exposing this server to untrusted clients.");
		return;
	}
	if (siteKey && !secret) {
		console.error("NEXT_PUBLIC_TURNSTILE_SITE_KEY is set but TURNSTILE_SECRET_KEY is missing. Login and registration are refused until the secret is configured.");
	}
}

export async function verifyTurnstileToken(
	env: Pick<CloudflareEnv, "TURNSTILE_SECRET_KEY">,
	request: Request,
	token: unknown,
): Promise<boolean> {
	const siteKey = turnstileSiteKey(env);
	const secret = turnstileSecret(env);
	if (!siteKey) return true;
	if (!secret) {
		console.error("NEXT_PUBLIC_TURNSTILE_SITE_KEY is set but TURNSTILE_SECRET_KEY is missing; login and registration are refused.");
		return false;
	}
	if (typeof token !== "string" || !token.trim() || token.length > 2048) return false;

	let response: Response;
	try {
		response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			signal: AbortSignal.timeout(10_000),
			body: JSON.stringify({
				secret,
				response: token,
				remoteip: getClientIp(request) ?? undefined,
				idempotency_key: newId("ts"),
			}),
		});
	} catch {
		return false;
	}

	if (!response.ok) return false;
	const result = (await response.json()) as TurnstileResponse;
	return result.success;
}
