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

/**
 * The client address a login or reset limit should use.
 * With a trusted proxy, the hop that proxy appended to X-Forwarded-For wins;
 * X-Real-IP is only a fallback when that header is absent. Otherwise the
 * socket address is the only value a direct client cannot forge.
 */
export function resolveProxiedClientIp(input: {
	trustProxy: boolean;
	forwardedFor?: string | string[] | null;
	realIp?: string | string[] | null;
	socketAddress?: string | null;
}): string | null {
	if (input.trustProxy) {
		const hop = forwardedHop(input.forwardedFor);
		if (hop) return hop;
		const real = (Array.isArray(input.realIp) ? input.realIp[0] : input.realIp)?.split(",")[0]?.trim();
		if (real) return real;
	}
	const socket = input.socketAddress?.trim();
	return socket || null;
}
