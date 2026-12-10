/**
 * The origin JMAP advertises and redirects to.
 *
 * Next, started on `0.0.0.0`, builds `request.url` from that bind address, so
 * a Railway request becomes `https://0.0.0.0:8080`. Discovery then redirects
 * clients at an address they cannot open. `APP_URL` wins. Otherwise a public
 * Host or the proxy's X-Forwarded-Host is used when the URL host is only the
 * bind address. The Node server drops a client-supplied forwarded host unless
 * it trusts the proxy, so this does not follow a forged host.
 */
const BIND_HOSTS = new Set(["0.0.0.0", "::", "[::]"]);

function isBindHost(host: string): boolean {
	const bare = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.replace(/:\d+$/, "");
	return BIND_HOSTS.has(bare.toLowerCase());
}

function lastHop(value: string | null): string {
	return value?.split(",").map((part) => part.trim()).filter(Boolean).at(-1) ?? "";
}

export function publicJmapOrigin(request: Request, appUrl?: string | null): string {
	const configured = appUrl?.trim();
	if (configured) {
		try {
			return new URL(configured).origin;
		} catch {
			// A bad APP_URL falls through to the request.
		}
	}
	const url = new URL(request.url);
	if (url.hostname && !isBindHost(url.hostname)) return url.origin;
	const host = [lastHop(request.headers.get("x-forwarded-host")), request.headers.get("host")?.trim() ?? ""].find((value) => value && !isBindHost(value));
	if (host) {
		const proto = lastHop(request.headers.get("x-forwarded-proto")).toLowerCase();
		const scheme = proto === "http" || proto === "https" ? proto : url.protocol.replace(":", "") || "https";
		try {
			return new URL(`${scheme}://${host}`).origin;
		} catch {
			// Keep the request URL when the host is not a valid origin.
		}
	}
	return url.origin;
}
