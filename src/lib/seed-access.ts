/**
 * Demo seeding is a development-only door. Production, and any process that
 * Railway has marked as a deployed service, refuses it even when NODE_ENV was
 * left unset.
 */
export function isSeedAllowed(env: Record<string, string | undefined> = process.env): boolean {
	if (env.NODE_ENV === "production") return false;
	if (env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID) return false;
	return env.NODE_ENV === "development" || env.NODE_ENV === "test";
}
