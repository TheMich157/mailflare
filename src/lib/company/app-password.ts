import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { apiKeys, mailboxes, mailboxAccess, mcpKeyMailboxes } from "@/db/schema";
import { generateAppPassword, scopesToJson } from "@/lib/api-keys";
import { availableAppPasswordProtocols } from "@/lib/auth/app-passwords";
import { createAuditLog } from "@/lib/mailboxes/audit";
import { newId } from "@/lib/ids";

export type MintedClientCredential = {
	id: string;
	name: string;
	email: string;
	sessionUrl: string;
	appPassword: string;
	protocols: string[];
	mailboxIds: string[];
};

/**
 * Mints a JMAP (and DAV when enabled) app password for a company user,
 * automatically scoped to every mailbox the user owns or has shared access to.
 */
export async function mintClientAppPasswordForUser(
	env: CloudflareEnv,
	requestOrigin: string,
	user: { id: string; email: string },
	label = "ClipSync Mail",
): Promise<MintedClientCredential> {
	const db = getDb(env);
	const [owned, shared] = await Promise.all([
		db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.userId, user.id)),
		db.select({ id: mailboxAccess.mailboxId }).from(mailboxAccess).where(eq(mailboxAccess.userId, user.id)),
	]);
	const mailboxIds = [...new Set([...owned.map((row) => row.id), ...shared.map((row) => row.id)])];
	const protocols = await availableAppPasswordProtocols(env);
	const { fullKey, prefix, hash, sha256 } = await generateAppPassword();
	const id = newId("key");
	const mailboxScopeEnabled = mailboxIds.length > 0;

	await db.insert(apiKeys).values({
		id,
		kind: "app",
		userId: user.id,
		name: label.trim().slice(0, 80) || "ClipSync Mail",
		prefix,
		keyHash: hash,
		keySha256: sha256,
		scopes: scopesToJson(protocols),
		mailboxScopeEnabled,
	});
	if (mailboxScopeEnabled) {
		await db.insert(mcpKeyMailboxes).values(mailboxIds.map((mailboxId) => ({ keyId: id, mailboxId })));
	}

	const origin = (env.APP_URL?.trim() || requestOrigin).replace(/\/+$/, "");
	return {
		id,
		name: label.trim().slice(0, 80) || "ClipSync Mail",
		email: user.email,
		sessionUrl: `${origin}/.well-known/jmap`,
		appPassword: fullKey,
		protocols,
		mailboxIds,
	};
}

/**
 * Mints a client key and records who asked for it. The plaintext password is
 * returned once and is not stored. Callers must already have checked that the
 * actor may manage this account and, for a browser session, consumed a
 * step-up grant bound to `user.id`.
 */
export async function mintManagedAppPassword(
	env: CloudflareEnv,
	requestOrigin: string,
	actorUserId: string,
	user: { id: string; email: string },
	label = "ClipSync Mail",
): Promise<MintedClientCredential> {
	const minted = await mintClientAppPasswordForUser(env, requestOrigin, user, label);
	await createAuditLog(env, {
		actorUserId,
		targetUserId: user.id,
		action: "auth.app_password_created",
		metadata: { keyId: minted.id, label: minted.name },
	});
	return minted;
}
