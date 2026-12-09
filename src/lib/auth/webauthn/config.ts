import { getBranding } from "@/lib/branding/service";
import { WebAuthnOriginError } from "./errors";

export type WebAuthnConfig = {
	origin: string;
	rpID: string;
	rpName: string;
};

function isLocalhost(hostname: string): boolean {
	return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname.endsWith(".localhost");
}

/**
 * Credentials are bound to one RP ID and origin. APP_URL is the canonical
 * public origin; without it the request origin is used, which is correct on
 * Workers and on a direct Node deployment, but not behind a proxy. Refuse a
 * non-local HTTP origin because browsers reject WebAuthn there anyway.
 */
function resolvePublicUrl(env: CloudflareEnv, request: Request): URL {
	const configured = env.APP_URL?.trim();
	if (configured) return new URL(configured);
	const raw = new URL(request.url);
	const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
	const forwardedHost = (request.headers.get("x-forwarded-host") || request.headers.get("host"))?.split(",")[0]?.trim();
	if (forwardedHost) {
		const proto = forwardedProto === "https" || forwardedProto === "http" ? `${forwardedProto}:` : raw.protocol;
		return new URL(`${proto}//${forwardedHost}`);
	}
	return raw;
}

export async function getWebAuthnConfig(env: CloudflareEnv, request: Request): Promise<WebAuthnConfig> {
	const url = resolvePublicUrl(env, request);
	if (url.protocol !== "https:" && !isLocalhost(url.hostname)) {
		throw new WebAuthnOriginError();
	}
	const { appName } = await getBranding(env);
	return { origin: url.origin, rpID: url.hostname, rpName: appName };
}

/** Where mailed links and admin recovery links should point. */
export function getPublicOrigin(env: CloudflareEnv, request: Request): string {
	return resolvePublicUrl(env, request).origin;
}
