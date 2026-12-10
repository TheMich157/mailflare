/**
 * The hop a reverse proxy appended to a forwarded header.
 * Everything before it was supplied by the client and must not be trusted.
 */
/**
 * Whether the process should believe the proxy hop in forwarded headers.
 * `TRUST_PROXY=0` always wins. Railway's own environment variables mean the
 * platform proxy is in front of the process even when the flag was forgotten.
 */
export function trustReverseProxy(flag?: string | null): boolean {
	const value = (flag ?? process.env.TRUST_PROXY ?? "").trim().toLowerCase();
	if (value === "0" || value === "false" || value === "no") return false;
	if (value === "1" || value === "true" || value === "yes") return true;
	return Boolean(
		process.env.RAILWAY_ENVIRONMENT
		|| process.env.RAILWAY_ENVIRONMENT_NAME
		|| process.env.RAILWAY_PROJECT_ID,
	);
}

export function forwardedHop(value: string | string[] | null | undefined): string | undefined {
	const raw = Array.isArray(value) ? value.at(-1) : value;
	return raw?.split(",").map((part) => part.trim()).filter(Boolean).at(-1);
}
