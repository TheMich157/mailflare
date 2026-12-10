/**
 * IMAP and SMTP submission auth budget.
 *
 * Railway's TCP proxy and the private socat relay present every connection
 * from one address, so a per-IP bucket would lock every mailbox at once.
 * Each account has its own key, and a process-wide cap still stops a spray
 * across many names. A missing or throwing limiter refuses the attempt.
 */

const GLOBAL_CAP = 500;
const GLOBAL_WINDOW_MS = 60_000;

type CapWindow = { count: number; resetAt: number };

let globalWindow: CapWindow = { count: 0, resetAt: 0 };

export function mailClientAuthKey(username: string): string {
	return `mail-auth:${username.trim().toLowerCase()}`;
}

/** One step of the shared cap. A clock that is not a finite timestamp refuses. */
export function spendMailClientAuthGlobal(window: CapWindow, now: number, cap = GLOBAL_CAP, periodMs = GLOBAL_WINDOW_MS): { allowed: boolean; window: CapWindow } {
	if (!Number.isFinite(now) || !Number.isFinite(cap) || cap < 1) return { allowed: false, window };
	if (window.resetAt <= now) {
		const next = { count: 1, resetAt: now + periodMs };
		return { allowed: true, window: next };
	}
	const count = window.count + 1;
	const next = { count, resetAt: window.resetAt };
	return { allowed: count <= cap, window: next };
}

export function resetMailClientAuthWindow(): void {
	globalWindow = { count: 0, resetAt: 0 };
}

/**
 * Whether this IMAP or SMTP sign-in may be checked. False when the account
 * budget or the global cap is spent, or when the limiter cannot be asked.
 */
export async function allowMailClientAuth(env: Pick<CloudflareEnv, "LOGIN_RATE_LIMIT">, username: string): Promise<boolean> {
	const limiter = env.LOGIN_RATE_LIMIT;
	if (!limiter) {
		console.warn("Mail client auth rate limiter is not configured");
		return false;
	}
	const account = username.trim().toLowerCase();
	if (!account) return false;
	try {
		const spent = spendMailClientAuthGlobal(globalWindow, Date.now());
		globalWindow = spent.window;
		if (!spent.allowed) return false;
		return (await limiter.limit({ key: mailClientAuthKey(account) })).success;
	} catch (error) {
		console.warn("Mail client auth rate limiter unavailable", error);
		return false;
	}
}
