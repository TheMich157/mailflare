import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import type { ApiAuthResult } from "@/lib/api/key-auth-types";
import { hasPasswordHash, verifyPassword } from "@/lib/auth/password";

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 512;

type CacheEntry = {
	expiresAt: number;
	passwordHash: string;
	userId: string;
};

const verifiedPasswordCache = new Map<string, CacheEntry>();

function pruneCache(now: number): void {
	if (verifiedPasswordCache.size < CACHE_MAX_ENTRIES) return;
	for (const [key, entry] of verifiedPasswordCache) {
		if (entry.expiresAt <= now) verifiedPasswordCache.delete(key);
	}
	if (verifiedPasswordCache.size >= CACHE_MAX_ENTRIES) {
		const oldest = verifiedPasswordCache.keys().next().value;
		if (oldest) verifiedPasswordCache.delete(oldest);
	}
}

async function cacheDigest(email: string, password: string): Promise<string> {
	const data = new TextEncoder().encode(`${email.trim().toLowerCase()}\0${password}`);
	const digest = await crypto.subtle.digest("SHA-256", data);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Decodes `Authorization: Basic ...` into `{ username, password }` with UTF-8
 * support. Returns null when the header is missing or not valid Basic auth.
 */
export function parseBasicCredentials(request: Request): { username: string; password: string } | null {
	const header = request.headers.get("Authorization") ?? "";
	if (!/^basic\s/i.test(header)) return null;
	let decoded: string;
	try {
		decoded = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6).trim()), (char) => char.charCodeAt(0)));
	} catch {
		return null;
	}
	const separator = decoded.indexOf(":");
	if (separator < 0) return null;
	return {
		username: decoded.slice(0, separator).trim(),
		password: decoded.slice(separator + 1),
	};
}

/** True when this email + password was recently verified by this server process. */
export async function isClientAccountPasswordCached(email: string, password: string): Promise<boolean> {
	const normalized = email.trim().toLowerCase();
	if (!normalized || !password) return false;
	const key = await cacheDigest(normalized, password);
	const cached = verifiedPasswordCache.get(key);
	if (!cached) return false;
	if (cached.expiresAt <= Date.now()) {
		verifiedPasswordCache.delete(key);
		return false;
	}
	return true;
}

/**
 * Authenticates a mail client (JMAP, IMAP, SMTP, desktop token exchange) using
 * the user's regular webmail email + password. Reads from primary DB so account
 * disables, deletions, and password changes take effect immediately.
 */
export async function authenticateClientAccountPassword(
	env: CloudflareEnv,
	input: { email: string; password: string },
): Promise<ApiAuthResult | null> {
	const email = input.email.trim().toLowerCase();
	const password = input.password;
	if (!email || !password || !email.includes("@")) return null;

	const db = getDb({ DB: env.DB_PRIMARY ?? env.DB });
	const [user] = await db
		.select()
		.from(users)
		.where(and(eq(users.email, email), isNull(users.deletedAt)))
		.limit(1);
	if (!user || user.disabled || !hasPasswordHash(user.passwordHash)) return null;

	const key = await cacheDigest(email, password);
	const now = Date.now();
	const cached = verifiedPasswordCache.get(key);
	let matched = false;
	if (cached && cached.expiresAt > now && cached.userId === user.id && cached.passwordHash === user.passwordHash) {
		matched = true;
	} else {
		if (cached) verifiedPasswordCache.delete(key);
		matched = verifyPassword(password, user.passwordHash);
		if (matched) {
			pruneCache(now);
			verifiedPasswordCache.set(key, {
				expiresAt: now + CACHE_TTL_MS,
				passwordHash: user.passwordHash,
				userId: user.id,
			});
		}
	}

	if (!matched) return null;

	return {
		keyId: "account-password",
		keyKind: "app",
		userId: user.id,
		email: user.email,
		scopes: ["jmap", "imap", "submission", "dav"],
		mailboxIds: null,
		user,
	};
}
