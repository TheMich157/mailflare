import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { folders, imapMessageUids, messages } from "@/db/schema";
import { authenticateAppPassword } from "@/lib/auth/app-passwords";
import { authenticateClientAccountPassword } from "@/lib/auth/client-password-auth";
import { allowMailClientAuth } from "@/lib/mail/client-auth-limit";
import { isUniqueConstraintError } from "@/lib/database-errors";
import { storeMessageAttachments } from "@/lib/email/attachments";
import { draftsVisibleTo, privateDraftForStatus } from "@/lib/email/draft-access";
import { deleteMessageWithObjects } from "@/lib/email/message-cleanup";
import { buildSnippet, parseRawMime } from "@/lib/email/parse";
import { sendEmail } from "@/lib/email/send";
import { newId } from "@/lib/ids";
import { hasMailboxPermission, listAccessibleMailboxes } from "@/lib/mailboxes/access";
import { getMailboxDomainAddresses } from "@/lib/mailboxes/domain-addresses";
import type { MailboxPermission } from "@/lib/mailboxes/types";
import type { MailClientAccount } from "./client-types";

function asDate(value: unknown): Date {
	if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
	if (typeof value === "number") return new Date(value > 1e12 ? value : value * 1000);
	if (typeof value === "bigint") return asDate(Number(value));
	if (typeof value === "string" && value) {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) return parsed;
	}
	return new Date();
}

function flagOn(value: unknown): boolean {
	return value === true || value === 1;
}

async function mailboxPermissions(env: CloudflareEnv, account: MailClientAccount): Promise<Map<string, MailboxPermission>> {
	const rows = await listAccessibleMailboxes(getDb(env), { id: account.userId, email: account.email, role: account.role });
	const allowed = account.mailboxIds ? new Set(account.mailboxIds) : null;
	const permissions = new Map<string, MailboxPermission>();
	for (const row of rows) {
		if (allowed && !allowed.has(row.id)) continue;
		permissions.set(row.id, row.permission);
	}
	return permissions;
}

function canChangeMail(permission: MailboxPermission | undefined): boolean {
	return permission === "full_access";
}

async function scopedMailboxIds(env: CloudflareEnv, account: MailClientAccount): Promise<string[]> {
	return [...(await mailboxPermissions(env, account)).keys()];
}

type Box = { name: string; attributes: string[]; status: string; folderId: string | null; mailboxId: string | null };

function imapScope(userId: string, box: Box): string {
	return box.folderId ? `${userId}:folder:${box.folderId}` : `${userId}:${box.status}`;
}

/** The next UID in this folder. A lost race retries; the unique key keeps two messages from sharing a number. */
async function allocateImapUid(env: CloudflareEnv, scope: string, messageId: string): Promise<number> {
	const db = getDb(env);
	const id = `${scope}:${messageId}`;
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const [existing] = await db
			.select({ uid: imapMessageUids.uid })
			.from(imapMessageUids)
			.where(and(eq(imapMessageUids.scope, scope), eq(imapMessageUids.messageId, messageId)))
			.limit(1);
		if (existing) return Number(existing.uid);
		const [maxRow] = await db
			.select({ uid: sql<number | null>`max(${imapMessageUids.uid})` })
			.from(imapMessageUids)
			.where(eq(imapMessageUids.scope, scope));
		const next = Number(maxRow?.uid ?? 0) + 1;
		try {
			await db.insert(imapMessageUids).values({ id, scope, messageId, uid: next });
			return next;
		} catch (error) {
			if (!isUniqueConstraintError(error)) throw error;
		}
	}
	throw new Error("Could not assign an IMAP UID");
}

async function listBoxes(env: CloudflareEnv, account: MailClientAccount): Promise<Box[]> {
	const ids = await scopedMailboxIds(env, account);
	const custom = ids.length
		? await getDb(env).select({ id: folders.id, name: folders.name, mailboxId: folders.mailboxId }).from(folders).where(inArray(folders.mailboxId, ids))
		: [];
	const boxes: Box[] = [
		{ name: "INBOX", attributes: ["\\Inbox", "\\HasNoChildren"], status: "received", folderId: null, mailboxId: null },
		{ name: "Sent", attributes: ["\\Sent", "\\HasNoChildren"], status: "sent", folderId: null, mailboxId: null },
		{ name: "Drafts", attributes: ["\\Drafts", "\\HasNoChildren"], status: "draft", folderId: null, mailboxId: null },
		{ name: "Junk", attributes: ["\\Junk", "\\HasNoChildren"], status: "spam", folderId: null, mailboxId: null },
		{ name: "Trash", attributes: ["\\Trash", "\\HasNoChildren"], status: "trash", folderId: null, mailboxId: null },
		{ name: "Archive", attributes: ["\\Archive", "\\HasNoChildren"], status: "archived", folderId: null, mailboxId: null },
	];
	for (const folder of custom) boxes.push({ name: folder.name, attributes: ["\\HasNoChildren"], status: "received", folderId: folder.id, mailboxId: folder.mailboxId });
	return boxes;
}

function findBox(boxes: Box[], name: string): Box | null {
	const wanted = name.trim().toLowerCase();
	return boxes.find((box) => box.name.toLowerCase() === wanted) ?? null;
}

function synthesize(row: { fromAddr: string; toAddr: string; ccAddr: string | null; subject: string | null; textBody: string | null; htmlBody: string | null; providerMessageId: string | null; createdAt: unknown }): Uint8Array {
	const headers = [
		`From: ${row.fromAddr.replace(/[\r\n]/g, " ")}`,
		`To: ${row.toAddr.replace(/[\r\n]/g, " ")}`,
		row.ccAddr ? `Cc: ${row.ccAddr.replace(/[\r\n]/g, " ")}` : "",
		`Subject: ${(row.subject ?? "").replace(/[\r\n]/g, " ")}`,
		`Date: ${asDate(row.createdAt).toUTCString()}`,
		row.providerMessageId ? `Message-ID: ${row.providerMessageId.replace(/[\r\n]/g, "")}` : "",
		"MIME-Version: 1.0",
	].filter(Boolean);
	const body = row.htmlBody ?? row.textBody ?? "";
	const type = row.htmlBody ? "text/html" : "text/plain";
	return Buffer.from(`${headers.join("\r\n")}\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${body}`, "utf8");
}

async function messageBytes(env: CloudflareEnv, row: Parameters<typeof synthesize>[0] & { rawR2Key: string | null }): Promise<Uint8Array> {
	if (row.rawR2Key) {
		const object = await env.BUCKET.get(row.rawR2Key);
		if (object) return new Uint8Array(await object.arrayBuffer());
	}
	return synthesize(row);
}

export async function authenticateMailClient(
	env: CloudflareEnv,
	protocol: "imap" | "submission",
	username: string,
	password: string,
	ip: string,
): Promise<MailClientAccount | null> {
	if (!(await allowMailClientAuth(env, username))) return null;
	const auth = await authenticateAppPassword(env, { secret: password, protocol, clientIp: ip || null });
	if (auth && auth.email.toLowerCase() === username.trim().toLowerCase()) {
		return { userId: auth.userId, email: auth.email, role: auth.user.role, mailboxIds: auth.mailboxIds };
	}
	const passwordAuth = await authenticateClientAccountPassword(env, { email: username, password });
	if (!passwordAuth) return null;
	return { userId: passwordAuth.userId, email: passwordAuth.email, role: passwordAuth.user.role, mailboxIds: passwordAuth.mailboxIds };
}

/** The mailbox a submission may send as, or null when the address is not one this account may send from. */
export async function mailboxIdForSender(env: CloudflareEnv, account: MailClientAccount, address: string): Promise<string | null> {
	const permissions = await mailboxPermissions(env, account);
	const wanted = address.trim().toLowerCase();
	const db = getDb(env);
	const rows = await listAccessibleMailboxes(db, { id: account.userId, email: account.email, role: account.role });
	for (const row of rows) {
		if (!permissions.has(row.id) || !hasMailboxPermission(row.permission, "send_on_behalf")) continue;
		const addresses = await getMailboxDomainAddresses(db, row);
		if (addresses.includes(wanted)) return row.id;
	}
	return null;
}

export function createImapBackend(env: CloudflareEnv) {
	return {
		authenticate: (username, password, ip) => authenticateMailClient(env, "imap", username, password, ip),
		async list(account) {
			return (await listBoxes(env, account)).map((box) => ({ name: box.name, attributes: box.attributes }));
		},
		async open(account, mailbox) {
			const box = findBox(await listBoxes(env, account), mailbox);
			const permissions = await mailboxPermissions(env, account);
			const ids = [...permissions.keys()];
			if (!box) return null;
			const writable = box.mailboxId ? canChangeMail(permissions.get(box.mailboxId)) : ids.some((id) => canChangeMail(permissions.get(id)));
			if (!ids.length) return { uidValidity: 1, uidNext: 1, writable, messages: [] };
			const db = getDb(env);
			const filters = [inArray(messages.mailboxId, ids), draftsVisibleTo(account.userId)];
			if (box.folderId) filters.push(eq(messages.folderId, box.folderId));
			else {
				filters.push(eq(messages.status, box.status));
				filters.push(isNull(messages.folderId));
			}
			const rows = await db
				.select({
					id: messages.id,
					mailboxId: messages.mailboxId,
					fromAddr: messages.fromAddr,
					toAddr: messages.toAddr,
					ccAddr: messages.ccAddr,
					subject: messages.subject,
					textBody: messages.textBody,
					htmlBody: messages.htmlBody,
					providerMessageId: messages.providerMessageId,
					inReplyTo: messages.inReplyTo,
					rawR2Key: messages.rawR2Key,
					read: messages.read,
					starred: messages.starred,
					createdAt: messages.createdAt,
				})
				.from(messages)
				.where(and(...filters))
				.orderBy(asc(messages.createdAt), asc(messages.id));
			const scope = imapScope(account.userId, box);
			const loaded: Array<{
				uid: number;
				id: string;
				writable: boolean;
				flags: string[];
				date: Date;
				subject: string | null;
				from: string | null;
				to: string | null;
				cc: string | null;
				text: string | null;
				messageId: string | null;
				inReplyTo: string | null;
				raw: () => Promise<Uint8Array>;
			}> = [];
			for (const row of rows) {
				loaded.push({
					uid: await allocateImapUid(env, scope, row.id),
					id: row.id,
					writable: canChangeMail(row.mailboxId ? permissions.get(row.mailboxId) : undefined),
					flags: [flagOn(row.read) ? "\\Seen" : "", flagOn(row.starred) ? "\\Flagged" : ""].filter(Boolean),
					date: asDate(row.createdAt),
					subject: row.subject,
					from: row.fromAddr,
					to: row.toAddr,
					cc: row.ccAddr,
					text: row.textBody,
					messageId: row.providerMessageId,
					inReplyTo: row.inReplyTo,
					raw: () => messageBytes(env, row),
				});
			}
			loaded.sort((left, right) => left.uid - right.uid);
			const uidNext = loaded.reduce((max, message) => Math.max(max, message.uid), 0) + 1;
			return { uidValidity: 1, uidNext, writable, messages: loaded };
		},
		async storeFlags(account, id, flags) {
			const permissions = await mailboxPermissions(env, account);
			const ids = [...permissions.keys()].filter((mailboxId) => canChangeMail(permissions.get(mailboxId)));
			if (!ids.length) return false;
			const updated = await getDb(env)
				.update(messages)
				.set({ read: flags.seen, starred: flags.flagged })
				.where(and(eq(messages.id, id), inArray(messages.mailboxId, ids), draftsVisibleTo(account.userId)))
				.returning({ id: messages.id });
			return updated.length > 0;
		},
		async expunge(account, mailbox, messageIds) {
			const permissions = await mailboxPermissions(env, account);
			const ids = [...permissions.keys()].filter((mailboxId) => canChangeMail(permissions.get(mailboxId)));
			if (!ids.length || !messageIds.length) return [];
			const db = getDb(env);
			const rows = await db
				.select({ id: messages.id, status: messages.status, rawR2Key: messages.rawR2Key })
				.from(messages)
				.where(and(inArray(messages.id, messageIds), inArray(messages.mailboxId, ids), draftsVisibleTo(account.userId)));
			const removed: string[] = [];
			for (const row of rows) {
				if (mailbox.toLowerCase() === "trash" || row.status === "trash") await deleteMessageWithObjects(env, db, row.id, row.rawR2Key);
				else await db.update(messages).set({ status: "trash", folderId: null, ...privateDraftForStatus("trash") }).where(eq(messages.id, row.id));
				removed.push(row.id);
			}
			return removed;
		},
		async append(account, mailbox, raw, flags) {
			const box = findBox(await listBoxes(env, account), mailbox);
			const permissions = await mailboxPermissions(env, account);
			if (!box) return null;
			const db = getDb(env);
			const rows = await listAccessibleMailboxes(db, { id: account.userId, email: account.email, role: account.role });
			const targetId = box.mailboxId ?? rows.find((row) => permissions.has(row.id) && `${row.localPart}@${row.hostname}`.toLowerCase() === account.email.toLowerCase())?.id;
			if (!targetId || !canChangeMail(permissions.get(targetId))) return null;
			let parsed: Awaited<ReturnType<typeof parseRawMime>> | null = null;
			try {
				parsed = await parseRawMime(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
			} catch {
				parsed = null;
			}
			const id = newId();
			const key = `imap/${id}.eml`;
			await env.BUCKET.put(key, raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
			const fromAddr = parsed?.fromAddr || account.email;
			const bare = (fromAddr.match(/<([^>]+)>/)?.[1] ?? fromAddr).trim().toLowerCase();
			try {
				await db.insert(messages).values({
					id,
					userId: account.userId,
					mailboxId: targetId,
					direction: box.status === "sent" ? "outbound" : "inbound",
					status: box.status,
					folderId: box.folderId,
					fromAddr,
					toAddr: parsed?.toAddr || account.email,
					ccAddr: parsed?.ccAddr ?? null,
					subject: parsed?.subject ?? null,
					snippet: buildSnippet(parsed?.text ?? null, parsed?.html ?? null),
					textBody: parsed?.text ?? null,
					htmlBody: parsed?.html ?? null,
					rawR2Key: key,
					read: flags.includes("\\Seen"),
					starred: flags.includes("\\Flagged"),
					privateDraft: box.status === "draft",
					providerMessageId: parsed?.messageId ?? null,
					inReplyTo: parsed?.inReplyTo ?? null,
					senderAddress: bare.length <= 191 ? bare : null,
					createdAt: parsed?.date ?? new Date(),
				});
				if (parsed?.attachments.length) await storeMessageAttachments(env, id, parsed.attachments, { validate: false });
			} catch (error) {
				await db.delete(messages).where(eq(messages.id, id)).catch(() => undefined);
				await env.BUCKET.delete(key).catch(() => undefined);
				throw error;
			}
			return allocateImapUid(env, imapScope(account.userId, box), id);
		},
	};
}

/**
 * Hand an authenticated submission to the same send path the webmail uses.
 * Recipients that are only on the envelope become Bcc.
 */
export async function deliverSubmittedMail(
	env: CloudflareEnv,
	account: MailClientAccount,
	envelope: { from: string; recipients: string[]; raw: Buffer },
): Promise<void> {
	const mailboxId = await mailboxIdForSender(env, account, envelope.from);
	if (!mailboxId) throw Object.assign(new Error("Sender address is not allowed"), { responseCode: 550 });
	const parsed = await parseRawMime(envelope.raw.buffer.slice(envelope.raw.byteOffset, envelope.raw.byteOffset + envelope.raw.byteLength) as ArrayBuffer);
	const headerTo = splitList(parsed.toAddr);
	const headerCc = splitList(parsed.ccAddr);
	const known = new Set([...headerTo, ...headerCc].map((address) => address.toLowerCase()));
	const bcc = envelope.recipients.filter((address) => !known.has(address.toLowerCase()));
	const to = headerTo.length ? headerTo : envelope.recipients;
	await sendEmail(env, {
		userId: account.userId,
		mailboxId,
		from: envelope.from,
		to,
		cc: headerCc,
		bcc,
		subject: parsed.subject ?? "",
		html: parsed.html ?? undefined,
		text: parsed.text ?? undefined,
		attachments: parsed.attachments,
		inReplyTo: parsed.inReplyTo,
		references: parsed.references,
	});
}

function splitList(value: string | null): string[] {
	if (!value) return [];
	return value.split(",").map((part) => (part.match(/<([^>]+)>/)?.[1] ?? part).trim()).filter((part) => part.includes("@"));
}
