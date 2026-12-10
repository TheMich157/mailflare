const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Demo seeding stays closed unless a process opts in with MAILFLARE_ALLOW_SEED=1
 * while it is a local development or test run. Production, Railway, and any
 * APP_URL that is not a local http(s) URL refuse the route even when that flag
 * is set.
 *
 * On the Node server a localhost URL is not enough: the caller can set
 * `Host: localhost`. The server stamps the TCP peer (never a forwarded
 * header) into `x-mailflare-peer-ip`, and seeding requires that peer to be
 * loopback.
 */

/** True for 127.0.0.0/8, ::1, and the IPv4-mapped forms of those. */
export function isLoopbackAddress(value: string | null | undefined): boolean {
	if (!value?.trim()) return false;
	let text = value.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
	if (text.startsWith("::ffff:")) text = text.slice("::ffff:".length);
	if (text === "::1") return true;
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
	if (!v4) return false;
	const octets = v4.slice(1).map((part) => Number(part));
	if (octets.some((octet) => octet > 255)) return false;
	return octets[0] === 127;
}

function isLocalHttpUrl(value: string | undefined): boolean {
	if (!value?.trim()) return false;
	try {
		const url = new URL(value);
		if (url.username || url.password) return false;
		if (url.protocol !== "http:" && url.protocol !== "https:") return false;
		const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
		return LOCAL_HOSTS.has(host);
	} catch {
		return false;
	}
}

export function isSeedAllowed(env: Record<string, string | undefined> = process.env, request?: Request): boolean {
	if ((env.MAILFLARE_ALLOW_SEED ?? "").trim() !== "1") return false;
	if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") return false;
	if (env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID) return false;
	if (!isLocalHttpUrl(env.APP_URL)) return false;
	if (request && !isLocalHttpUrl(request.url)) return false;
	if (env.MAILFLARE_RUNTIME === "node") {
		if (!request || !isLoopbackAddress(request.headers.get("x-mailflare-peer-ip"))) return false;
	}
	return true;
}
