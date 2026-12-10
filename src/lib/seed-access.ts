const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * A missing APP_URL is not a public deployment. A value that is not a local
 * URL, or that cannot be parsed, is.
 */
function appUrlIsLocal(value: string | undefined): boolean {
	if (!value?.trim()) return true;
	try {
		const host = new URL(value).hostname.replace(/^\[|\]$/g, "").toLowerCase();
		return LOCAL_HOSTS.has(host);
	} catch {
		return false;
	}
}

/**
 * Demo seeding stays closed unless a process opts in with MAILFLARE_ALLOW_SEED=1
 * while it is a local development or test run. Production, Railway, and any
 * APP_URL that is not localhost refuse the route even when that flag is set.
 */
export function isSeedAllowed(env: Record<string, string | undefined> = process.env): boolean {
	if (env.MAILFLARE_ALLOW_SEED !== "1") return false;
	if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") return false;
	if (env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID) return false;
	return appUrlIsLocal(env.APP_URL);
}
