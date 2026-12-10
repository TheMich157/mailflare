import { eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { appSettings, domains, mailboxAliases, mailboxes, users } from "@/db/schema";

const DIRECTORY_SETTINGS_ID = "company_directory_v1";

export type DirectoryProfileMeta = {
	position?: string;
	discordUsername?: string;
	discordUserId?: string;
	createdAtOverride?: string;
};

export type CompanyDirectoryEntry = {
	id: string;
	kind: "staff" | "department";
	targetId: string;
	name: string;
	email: string;
	otherEmails: string[];
	role: "primary_admin" | "admin" | "staff" | "department";
	position: string;
	discordUsername: string;
	discordUserId: string;
	createdAt: string;
	disabled: boolean;
	hasAvatar: boolean;
	avatarUrl: string | null;
};

type StoredDirectoryMap = Record<string, DirectoryProfileMeta>;

export async function readDirectoryMetaMap(env: CloudflareEnv): Promise<StoredDirectoryMap> {
	try {
		const [row] = await getDb(env)
			.select({ raw: appSettings.sesReceiving })
			.from(appSettings)
			.where(eq(appSettings.id, DIRECTORY_SETTINGS_ID))
			.limit(1);
		if (!row?.raw) return {};
		const parsed = JSON.parse(row.raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return parsed as StoredDirectoryMap;
	} catch {
		return {};
	}
}

export async function updateDirectoryMeta(
	env: CloudflareEnv,
	entryId: string,
	patch: DirectoryProfileMeta,
): Promise<DirectoryProfileMeta> {
	const current = await readDirectoryMetaMap(env);
	const clean: DirectoryProfileMeta = {
		position: (patch.position ?? current[entryId]?.position ?? "").trim().slice(0, 100),
		discordUsername: (patch.discordUsername ?? current[entryId]?.discordUsername ?? "").trim().replace(/^@+/, "").slice(0, 64),
		discordUserId: (patch.discordUserId ?? current[entryId]?.discordUserId ?? "").trim().replace(/[^0-9]/g, "").slice(0, 32),
		createdAtOverride: (patch.createdAtOverride ?? current[entryId]?.createdAtOverride ?? "").trim().slice(0, 32),
	};
	current[entryId] = clean;
	const serialized = JSON.stringify(current);
	const now = new Date();
	await getDb(env)
		.insert(appSettings)
		.values({
			id: DIRECTORY_SETTINGS_ID,
			appName: "Company Directory",
			sesReceiving: serialized,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: appSettings.id,
			set: { sesReceiving: serialized, updatedAt: now },
		});
	return clean;
}

function toIsoDate(value: Date | string | number | null | undefined): string {
	if (!value) return new Date().toISOString();
	const d = value instanceof Date ? value : new Date(value);
	return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export async function listCompanyDirectory(
	env: CloudflareEnv,
	query = "",
	options: { includeDiscordIds?: boolean } = {},
): Promise<CompanyDirectoryEntry[]> {
	const db = getDb(env);
	const [metaMap, userRows, mailboxRows, aliasRows] = await Promise.all([
		readDirectoryMetaMap(env),
		db.select().from(users).where(isNull(users.deletedAt)),
		db
			.select({
				id: mailboxes.id,
				userId: mailboxes.userId,
				localPart: mailboxes.localPart,
				hostname: domains.hostname,
				displayName: mailboxes.displayName,
				type: mailboxes.type,
				disabled: mailboxes.disabled,
				createdAt: mailboxes.createdAt,
			})
			.from(mailboxes)
			.innerJoin(domains, eq(mailboxes.domainId, domains.id)),
		db
			.select({
				mailboxId: mailboxAliases.mailboxId,
				localPart: mailboxAliases.localPart,
				hostname: domains.hostname,
			})
			.from(mailboxAliases)
			.innerJoin(domains, eq(mailboxAliases.domainId, domains.id)),
	]);

	const aliasesByMailbox = new Map<string, string[]>();
	for (const a of aliasRows) {
		const addr = `${a.localPart}@${a.hostname}`.toLowerCase();
		const list = aliasesByMailbox.get(a.mailboxId) ?? [];
		list.push(addr);
		aliasesByMailbox.set(a.mailboxId, list);
	}

	const personalMailboxesByUser = new Map<string, string[]>();
	for (const m of mailboxRows) {
		if (m.type !== "shared") {
			const addr = `${m.localPart}@${m.hostname}`.toLowerCase();
			const list = personalMailboxesByUser.get(m.userId) ?? [];
			list.push(addr);
			for (const al of aliasesByMailbox.get(m.id) ?? []) list.push(al);
			personalMailboxesByUser.set(m.userId, list);
		}
	}

	const entries: CompanyDirectoryEntry[] = [];

	for (const u of userRows) {
		const entryId = `user:${u.id}`;
		const meta = metaMap[entryId] ?? {};
		const primary = u.email.toLowerCase();
		const otherSet = new Set<string>(personalMailboxesByUser.get(u.id) ?? []);
		otherSet.delete(primary);

		const role: CompanyDirectoryEntry["role"] = u.isPrimaryAdmin
			? "primary_admin"
			: u.role === "admin"
				? "admin"
				: "staff";
		const defaultPosition = u.isPrimaryAdmin ? "Primary Admin" : u.role === "admin" ? "Administrator" : "Staff Member";

		entries.push({
			id: entryId,
			kind: "staff",
			targetId: u.id,
			name: u.name || primary.split("@")[0],
			email: primary,
			otherEmails: [...otherSet],
			role,
			position: meta.position || defaultPosition,
			discordUsername: meta.discordUsername || "",
			discordUserId: meta.discordUserId || "",
			createdAt: meta.createdAtOverride || toIsoDate(u.createdAt),
			disabled: !!u.disabled,
			hasAvatar: !!u.avatarKey,
			avatarUrl: u.avatarKey ? `/api/accounts/${u.id}/avatar` : null,
		});
	}

	for (const m of mailboxRows) {
		if (m.type !== "shared") continue;
		const entryId = `mailbox:${m.id}`;
		const meta = metaMap[entryId] ?? {};
		const primary = `${m.localPart}@${m.hostname}`.toLowerCase();
		const otherSet = new Set<string>(aliasesByMailbox.get(m.id) ?? []);
		otherSet.delete(primary);

		entries.push({
			id: entryId,
			kind: "department",
			targetId: m.id,
			name: m.displayName || m.localPart,
			email: primary,
			otherEmails: [...otherSet],
			role: "department",
			position: meta.position || "Department Inbox",
			discordUsername: meta.discordUsername || "",
			discordUserId: meta.discordUserId || "",
			createdAt: meta.createdAtOverride || toIsoDate(m.createdAt),
			disabled: !!m.disabled,
			hasAvatar: false,
			avatarUrl: null,
		});
	}

	if (!options.includeDiscordIds) {
		for (const entry of entries) entry.discordUserId = "";
	}

	const q = query.trim().toLowerCase();
	const filtered = q
		? entries.filter((e) =>
				e.name.toLowerCase().includes(q) ||
				e.email.toLowerCase().includes(q) ||
				e.position.toLowerCase().includes(q) ||
				e.discordUsername.toLowerCase().includes(q) ||
				e.otherEmails.some((addr) => addr.includes(q)),
			)
		: entries;

	return filtered.sort((a, b) => {
		if (a.kind !== b.kind) return a.kind === "staff" ? -1 : 1;
		return a.name.localeCompare(b.name);
	});
}
