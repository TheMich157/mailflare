/**
 * How many proxy hops in front of this process may be believed.
 *
 * Express hop counting: the socket peer is hop 1, and `X-Forwarded-For` is
 * then read from the right. `1` is one reverse proxy that appended the client
 * (nginx, Caddy). Railway's public edge is two hops away — the header is
 * `client, edge` and the socket is a third internal address — so the owner
 * sets `TRUST_PROXY=2`. `0` / unset (except on Railway) ignores the header.
 * An explicit value always wins. When the variable is unset, Railway's own
 * environment variables select 2 so a forgotten setting does not put every
 * visitor in the edge address's rate-limit bucket.
 */
export function trustedProxyHops(flag?: string | null): number {
	const value = (flag ?? process.env.TRUST_PROXY ?? "").trim().toLowerCase();
	if (value === "0" || value === "false" || value === "no" || value === "off") return 0;
	if (value === "1" || value === "true" || value === "yes" || value === "on") return 1;
	if (/^\d+$/.test(value)) return Math.min(Number(value), 32);
	if (value !== "") return 0;
	return railwayProxyPresent() ? 2 : 0;
}

function railwayProxyPresent(): boolean {
	return Boolean(
		process.env.RAILWAY_ENVIRONMENT
		|| process.env.RAILWAY_ENVIRONMENT_NAME
		|| process.env.RAILWAY_PROJECT_ID
		|| process.env.RAILWAY_SERVICE_ID,
	);
}

/** Whether the process should believe the proxy hop in forwarded headers. */
export function trustReverseProxy(flag?: string | null): boolean {
	return trustedProxyHops(flag) > 0;
}

/**
 * Client address for rate limits. Entries further left than the trusted hop
 * count were supplied by the client and are ignored, so a prepended address
 * cannot choose a fresh bucket. With Railway's two trusted hops the edge
 * address is skipped and two visitors do not share it.
 */
export function clientIpFromForwarded(input: {
	forwardedFor: string | string[] | undefined;
	socketAddress?: string | null;
	trustedHops: number;
}): string | undefined {
	const forwarded = parseForwardedList(input.forwardedFor);
	const socket = input.socketAddress?.trim() || undefined;
	if (input.trustedHops <= 0) return socket;
	// Closest to the app first: the TCP peer, then X-Forwarded-For from the right.
	const chain = [...(socket ? [socket] : []), ...forwarded.reverse()];
	if (!chain.length) return undefined;
	return chain[Math.min(input.trustedHops, chain.length - 1)];
}

function parseForwardedList(value: string | string[] | undefined): string[] {
	const raw = Array.isArray(value) ? value.at(-1) : value;
	return raw?.split(",").map((part) => part.trim()).filter(Boolean) ?? [];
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
