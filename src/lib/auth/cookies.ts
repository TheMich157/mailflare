import { cookies } from "next/headers";
import { SESSION_COOKIE, getUserFromSession } from "@/lib/auth/session";
import { hasValidSessionMutationOrigin } from "./origin";
import { UnauthorizedError } from "./unauthorized";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function sessionTokenFromCookieHeader(header: string | null): string | undefined {
	if (!header) return undefined;
	const match = header.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
	if (!match?.[1]) return undefined;
	try {
		return decodeURIComponent(match[1]);
	} catch {
		return undefined;
	}
}

export async function getCurrentUser(env: CloudflareEnv, request?: Request) {
	// Browser sessions travel only in the HttpOnly cookie. An Authorization
	// bearer is an API key or a device key and is authenticated by those
	// routes; accepting it here let a stolen localStorage token skip the
	// Origin check.
	const headerToken = sessionTokenFromCookieHeader(request?.headers.get("cookie") ?? null);
	let cookieToken: string | undefined;
	if (!headerToken) {
		try {
			cookieToken = (await cookies()).get(SESSION_COOKIE)?.value;
		} catch {
			// Next has no request store when a handler is called outside a request.
			// The cookie header above is the session in that case.
			cookieToken = undefined;
		}
	}
	const token = headerToken ?? cookieToken;
	if (!token) return null;
	if (request && MUTATING_METHODS.has(request.method.toUpperCase()) && !hasValidSessionMutationOrigin(request)) return null;
	const user = await getUserFromSession(env, token);
	return user?.disabled || user?.deletedAt ? null : user;
}

export async function requireUser(env: CloudflareEnv, request?: Request) {
	const user = await getCurrentUser(env, request);
	if (!user) throw new UnauthorizedError();
	return user;
}
