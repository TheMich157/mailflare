import { getClientIp } from "./client-ip";

/**
 * Key rate limits by the resolved client IP. Without a per-client key every
 * visitor lands in one shared "unknown" bucket and scanners can lock out
 * legitimate logins; trusting raw forwarding headers here would be worse —
 * a client could rotate them to leave the bucket entirely.
 */
function clientRateLimitKey(request: Request): string {
	return getClientIp(request) ?? "unknown";
}

function refused(reason: string, error?: unknown): false {
	console.warn(reason, error);
	return false;
}

/** Mobile sign-ins have their own, stricter budget (they skip Turnstile). */
export async function allowDeviceLoginAttempt(env: CloudflareEnv, request: Request): Promise<boolean> {
	const limiter = env.DEVICE_LOGIN_RATE_LIMIT ?? env.LOGIN_RATE_LIMIT;
	if (!limiter) return refused("Device login rate limiter is not configured");
	try {
		return (await limiter.limit({ key: `device:${clientRateLimitKey(request)}` })).success;
	} catch (error) {
		return refused("Device login rate limiter unavailable", error);
	}
}

/** Public booking submissions send mail from the host's address, so they get a per-client budget of their own. */
export async function allowBookingAttempt(env: CloudflareEnv, request: Request): Promise<boolean> {
	if (!env.LOGIN_RATE_LIMIT) return refused("Booking rate limiter is not configured");
	try {
		return (await env.LOGIN_RATE_LIMIT.limit({ key: `booking:${clientRateLimitKey(request)}` })).success;
	} catch (error) {
		return refused("Booking rate limiter unavailable", error);
	}
}

/**
 * One budget per account, shared by the web login and the device login.
 * The IP budget alone does not stop a guess spread across many addresses.
 */
export async function allowAccountLoginAttempt(env: CloudflareEnv, email: string): Promise<boolean> {
	if (!env.LOGIN_RATE_LIMIT) return refused("Account login rate limiter is not configured");
	const account = email.trim().toLowerCase();
	if (!account) return true;
	try {
		return (await env.LOGIN_RATE_LIMIT.limit({ key: `acct:${account}` })).success;
	} catch (error) {
		return refused("Account login rate limiter unavailable", error);
	}
}

export async function allowLoginAttempt(env: CloudflareEnv, request: Request): Promise<boolean> {
	if (!env.LOGIN_RATE_LIMIT) return refused("Login rate limiter is not configured");
	try {
		const outcome = await env.LOGIN_RATE_LIMIT.limit({ key: clientRateLimitKey(request) });
		return outcome.success;
	} catch (error) {
		return refused("Login rate limiter unavailable", error);
	}
}
