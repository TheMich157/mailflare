import { newId } from "@/lib/ids";
import { getClientIp } from "@/lib/auth/client-ip";

type TurnstileResponse = {
	success: boolean;
	"error-codes"?: string[];
};

export async function verifyTurnstileToken(
	env: Pick<CloudflareEnv, "TURNSTILE_SECRET_KEY">,
	request: Request,
	token: unknown,
): Promise<boolean> {
	const secret = env.TURNSTILE_SECRET_KEY?.trim();
	if (!secret) {
		if (turnstileFailClosed()) {
			console.error("TURNSTILE_SECRET_KEY is not set; login and registration are refused.");
			return false;
		}
		return true;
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

/** Production and Railway refuse sign-in when the captcha secret was never configured. */
export function turnstileFailClosed(env: Record<string, string | undefined> = process.env): boolean {
	if (env.NODE_ENV === "production") return true;
	return Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID);
}
