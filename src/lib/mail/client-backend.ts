import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { domains, folders, mailboxAliases, mailboxes, messages } from "@/db/schema";
import { authenticateAppPassword } from "@/lib/auth/app-passwords";
import { draftsVisibleTo, privateDraftForStatus } from "@/lib/email/draft-access";
import { deleteMessageWithObjects } from "@/lib/email/message-cleanup";
import { buildSnippet, parseRawMime } from "@/lib/email/parse";
import { sendEmail } from "@/lib/email/send";
import { newId } from "@/lib/ids";
import { listAccessibleMailboxIds } from "@/lib/mailboxes/access";
import type { MailClientAccount } from "./client-types";

const UID_SPACE = 2147483646;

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

function isOff(value: unknown): boolean {
	return value === false || value === 0;
}

function uidFor(id: string, used: Set<number>): number {
	let hash = 2166136261;
	for (let index = 0; index < id.length; index += 1) {
		hash ^= id.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	let uid = (hash >>> 0) % UID_SPACE + 1;
	while (used.has(uid)) uid = uid === UID_SPACE ? 1 : uid + 1;
	used.add(uid);
	return uid;
}

async function scopedMailboxIds(env: CloudflareEnv, account: MailClientAccount): Promise<string[]> {
	const ids = await listAccessibleMailboxIds(getDb(env), { id: account.userId, email: account.email, role: account.role });
	if (!account.mailboxIds) return ids;
	const allowed = new Set(account.mailboxIds);
	return ids.filter((id) => allowed.has(id));
}

type Box = { name: string; attributes: string[]; status: string; folderId: string | null };

async function listBoxes(env: CloudflareEnv, account: MailClientAccount): Promise<Box[]> {
	const ids = await scopedMailboxIds(env, account);
	const custom = ids.length
		? await getDb(env).select({ id: folders.id, name: folders.name }).from(folders).where(inArray(folders.mailboxId, ids))
		: [];
	const boxes: Box[] = [
		{ name: "INBOX", attributes: ["\\Inbox", "\\HasNoChildren"], status: "received", folderId: null },
		{ name: "Sent", attributes: ["\\Sent", "\\HasNoChildren"], status: "sent", folderId: null },
		{ name: "Drafts", attributes: ["\\Drafts", "\\HasNoChildren"], status: "draft", folderId: null },
		{ name: "Junk", attributes: ["\\Junk", "\\HasNoChildren"], status: "spam", folderId: null },
		{ name: "Trash", attributes: ["\\Trash", "\\HasNoChildren"], status: "trash", folderId: null },
		{ name: "Archive", attributes: ["\\Archive", "\\HasNoChildren"], status: "archived", folderId: null },
	];
	for (const folder of custom) boxes.push({ name: folder.name, attributes: ["\\HasNoChildren"], status: "received", folderId: folder.id });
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
	const auth = await authenticateAppPassword(env, { secret: password, protocol, clientIp: ip || null });
	if (!auth) return null;
	if (auth.email.toLowerCase() !== username.trim().toLowerCase()) return null;
	return { userId: auth.userId, email: auth.email, role: auth.user.role, mailboxIds: auth.mailboxIds };
}

/** The mailbox a submission may send as, or null when the address is not one of the account's. */
export async function mailboxIdForSender(env: CloudflareEnv, account: MailClientAccount, address: string): Promise<string | null> {
	const ids = await scopedMailboxIds(env, account);
	if (!ids.length) return null;
	const wanted = address.trim().toLowerCase();
	const db = getDb(env);
	const rows = await db
		.select({ id: mailboxes.id, localPart: mailboxes.localPart, hostname: domains.hostname, disabled: mailboxes.disabled })
		.from(mailboxes)
		.innerJoin(domains, eq(mailboxes.domainId, domains.id))
		.where(inArray(mailboxes.id, ids));
	const direct = rows.find((row) => !flagOn(row.disabled) && `${row.localPart}@${row.hostname}`.toLowerCase() === wanted);
	if (direct) return direct.id;
	const aliases = await db
		.select({ mailboxId: mailboxAliases.mailboxId, localPart: mailboxAliases.localPart, hostname: domains.hostname, enabled: mailboxAliases.enabled })
		.from(mailboxAliases)
		.innerJoin(domains, eq(mailboxAliases.domainId, domains.id))
		.where(inArray(mailboxAliases.mailboxId, ids));
	return aliases.find((row) => !isOff(row.enabled) && `${row.localPart}@${row.hostname}`.toLowerCase() === wanted)?.mailboxId ?? null;
}

export function createImapBackend(env: CloudflareEnv) {
	return {
		authenticate: (username, password, ip) => authenticateMailClient(env, "imap", username, password, ip),
		async list(account) {
			return (await listBoxes(env, account)).map((box) => ({ name: box.name, attributes: box.attributes }));
		},
		async open(account, mailbox) {
			const box = findBox(await listBoxes(env, account), mailbox);
			const ids = await scopedMailboxIds(env, account);
			if (!box) return null;
			if (!ids.length) return { uidValidity: 1, uidNext: 1, messages: [] };
			const db = getDb(env);
			const filters = [inArray(messages.mailboxId, ids), eq(messages.status, box.status), draftsVisibleTo(account.userId)];
			if (box.name === "INBOX") filters.push(isNull(messages.folderId));
			if (box.folderId) filters.push(eq(messages.folderId, box.folderId));
			const rows = await db
				.select({
					id: messages.id,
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
			const used = new Set<number>();
			const loaded = rows.map((row) => ({
				uid: uidFor(row.id, used),
				id: row.id,
				flags: [flagOn(row.read) ? "\\Seen" : "", flagOn(row.starred) ? "\\Flagged" : ""].filter(Boolean),
				date: asDate(row.createdAt),
				subject: row.subject,
				from: row.fromAddr,
				to: row.toAddr,
				cc: row.ccAddr,
				messageId: row.providerMessageId,
				inReplyTo: row.inReplyTo,
				raw: () => messageBytes(env, row),
			}));
			const uidNext = loaded.reduce((max, message) => Math.max(max, message.uid), 0) + 1;
			return { uidValidity: 1, uidNext, messages: loaded };
		},
		async storeFlags(account, id, flags) {
			const ids = await scopedMailboxIds(env, account);
			if (!ids.length) return;
			await getDb(env)
				.update(messages)
				.set({ read: flags.seen, starred: flags.flagged })
				.where(and(eq(messages.id, id), inArray(messages.mailboxId, ids), draftsVisibleTo(account.userId)));
		},
		async expunge(account, mailbox, messageIds) {
			const ids = await scopedMailboxIds(env, account);
			if (!ids.length || !messageIds.length) return;
			const db = getDb(env);
			const rows = await db
				.select({ id: messages.id, status: messages.status, rawR2Key: messages.rawR2Key })
				.from(messages)
				.where(and(inArray(messages.id, messageIds), inArray(messages.mailboxId, ids), draftsVisibleTo(account.userId)));
			for (const row of rows) {
				if (mailbox.toLowerCase() === "trash" || row.status === "trash") await deleteMessageWithObjects(env, db, row.id, row.rawR2Key);
				else await db.update(messages).set({ status: "trash", ...privateDraftForStatus("trash") }).where(eq(messages.id, row.id));
			}
		},
		async append(account, mailbox, raw, flags) {
			const box = findBox(await listBoxes(env, account), mailbox);
			const ids = await scopedMailboxIds(env, account);
			if (!box || !ids.length) return null;
			const db = getDb(env);
			const owned = await db
				.select({ id: mailboxes.id, localPart: mailboxes.localPart, hostname: domains.hostname })
				.from(mailboxes)
				.innerJoin(domains, eq(mailboxes.domainId, domains.id))
				.where(inArray(mailboxes.id, ids));
			const mailboxId = owned.find((row) => `${row.localPart}@${row.hostname}`.toLowerCase() === account.email.toLowerCase())?.id ?? owned[0]?.id;
			if (!mailboxId) return null;
			let parsed: Awaited<ReturnType<typeof parseRawMime>> | null = null;
			try {
				parsed = await parseRawMime(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
			} catch {
				parsed = null;
			}
			const id = newId();
			const present = await db.select({ id: messages.id }).from(messages).where(and(inArray(messages.mailboxId, ids), eq(messages.status, box.status)));
			const used = new Set<number>();
			for (const row of present) uidFor(row.id, used);
			const uid = uidFor(id, used);
			const key = `imap/${id}.eml`;
			await env.BUCKET.put(key, raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
			const fromAddr = parsed?.fromAddr || account.email;
			const bare = (fromAddr.match(/<([^>]+)>/)?.[1] ?? fromAddr).trim().toLowerCase();
			try {
				await db.insert(messages).values({
					id,
					userId: account.userId,
					mailboxId,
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
			} catch (error) {
				await env.BUCKET.delete(key).catch(() => undefined);
				throw error;
			}
			return uid;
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
