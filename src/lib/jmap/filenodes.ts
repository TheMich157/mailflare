import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { driveItems, driveShares, users } from "@/db/schema";
import { collectDriveDescendants, deleteDriveItems, getDriveChain, getDriveItem, getDriveRole } from "@/lib/drive/access";
import { deleteUnreferencedObjects } from "@/lib/drive/shared-objects";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import type { DriveRole, DriveRow } from "@/lib/drive/types";
import { canEditDrive, DRIVE_MAX_DEPTH, DRIVE_MAX_NAME_LENGTH, driveObjectKey } from "@/lib/drive/utils";
import { newId } from "@/lib/ids";
import { deleteUpload, readBlob, readUpload } from "./blobs";
import { LIMITS } from "./constants";
import { invalidArguments, JmapError, unsupportedFilter } from "./errors";
import { decodeBlobId, driveBlobId, isSharedDriveAccount, sharedDriveAccountId } from "./ids";
import type { JmapContext, JmapSetError } from "./types";

export type JmapFileRights = {
	mayRead: boolean;
	mayAddChildren: boolean;
	mayRename: boolean;
	mayDelete: boolean;
	mayModifyContent: boolean;
	mayShare: boolean;
};

export type JmapFileNode = {
	id: string;
	parentId: string | null;
	blobId: string | null;
	size: number | null;
	name: string;
	type: string | null;
	nodeType: "directory" | "file";
	created: string;
	modified: string;
	accessed: string;
	executable: boolean;
	isSubscribed: boolean;
	role: string | null;
	myRights: JmapFileRights;
	shareWith: Record<string, JmapFileRights> | null;
};

type DriveSpace = {
	kind: "personal" | "shared";
	accountId: string;
};

type ResolvedNode = {
	row: DriveRow;
	parentId: string | null;
	role: DriveRole;
	node: JmapFileNode;
};

type CollisionPolicy = "reject" | "rename" | "replace" | "newest";

const KNOWN_FILENODE_FILTER_KEYS = new Set([
	"operator",
	"conditions",
	"parentId",
	"isTopLevel",
	"hasParentId",
	"ancestorId",
	"nameMatch",
	"name",
	"nodeType",
	"minSize",
	"maxSize",
	"type",
	"role",
	"blobId",
	"isSubscribed",
	"executable",
	"createdBefore",
	"createdAfter",
	"modifiedBefore",
	"modifiedAfter",
]);

export function rightsForDriveRole(role: DriveRole): JmapFileRights {
	if (role === "owner") {
		return {
			mayRead: true,
			mayAddChildren: true,
			mayRename: true,
			mayDelete: true,
			mayModifyContent: true,
			mayShare: true,
		};
	}
	if (role === "edit") {
		return {
			mayRead: true,
			mayAddChildren: true,
			mayRename: true,
			mayDelete: true,
			mayModifyContent: true,
			mayShare: false,
		};
	}
	return {
		mayRead: true,
		mayAddChildren: false,
		mayRename: false,
		mayDelete: false,
		mayModifyContent: false,
		mayShare: false,
	};
}

/** Validate a JMAP FileNode leaf name without mangling valid names or accepting path separators. */
export function validateFileNodeName(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const name = value.trim();
	if (!name || name === "." || name === "..") return null;
	if (new TextEncoder().encode(name).byteLength > DRIVE_MAX_NAME_LENGTH) return null;
	for (let index = 0; index < name.length; index += 1) {
		const code = name.charCodeAt(index);
		if (code < 0x20 || code === 0x7f || name[index] === "/" || name[index] === "\\") {
			return null;
		}
	}
	return name;
}

/**
 * Case-insensitive glob matcher supporting `*`, `?`, and `[...]` character classes
 * (including Flectar's `[*]`, `[?]`, `[[]` escaped literals) without regex backtracking.
 */
export function matchFileNodeGlob(pattern: string, target: string): boolean {
	type Token = { kind: "star" } | { kind: "any" } | { kind: "char"; value: string } | { kind: "class"; chars: Set<string>; negated: boolean };
	const tokens: Token[] = [];
	const lowerPattern = pattern.toLowerCase();
	const lowerTarget = target.toLowerCase();

	for (let index = 0; index < lowerPattern.length; index += 1) {
		const ch = lowerPattern[index];
		if (ch === "*") {
			if (tokens[tokens.length - 1]?.kind !== "star") tokens.push({ kind: "star" });
		} else if (ch === "?") {
			tokens.push({ kind: "any" });
		} else if (ch === "[") {
			let end = index + 1;
			let negated = false;
			if (end < lowerPattern.length && (lowerPattern[end] === "!" || lowerPattern[end] === "^")) {
				negated = true;
				end += 1;
			}
			// A leading `]` inside a bracket class is treated as a literal character.
			if (end < lowerPattern.length && lowerPattern[end] === "]") end += 1;
			while (end < lowerPattern.length && lowerPattern[end] !== "]") end += 1;
			if (end >= lowerPattern.length) {
				tokens.push({ kind: "char", value: "[" });
			} else {
				const body = lowerPattern.slice(index + 1 + (negated ? 1 : 0), end);
				const chars = new Set<string>();
				for (let pos = 0; pos < body.length; pos += 1) {
					if (pos + 2 < body.length && body[pos + 1] === "-") {
						const startCode = body.charCodeAt(pos);
						const endCode = body.charCodeAt(pos + 2);
						for (let code = Math.min(startCode, endCode); code <= Math.max(startCode, endCode); code += 1) {
							chars.add(String.fromCharCode(code));
						}
						pos += 2;
					} else {
						chars.add(body[pos]);
					}
				}
				tokens.push({ kind: "class", chars, negated });
				index = end;
			}
		} else {
			tokens.push({ kind: "char", value: ch });
		}
	}

	const m = tokens.length;
	const n = lowerTarget.length;
	let dp = new Uint8Array(n + 1);
	dp[0] = 1;

	for (let ti = 0; ti < m; ti += 1) {
		const token = tokens[ti];
		const next = new Uint8Array(n + 1);
		if (token.kind === "star") {
			let seen = 0;
			for (let j = 0; j <= n; j += 1) {
				if (dp[j]) seen = 1;
				next[j] = seen;
			}
		} else {
			for (let j = 1; j <= n; j += 1) {
				if (!dp[j - 1]) continue;
				const ch = lowerTarget[j - 1];
				if (token.kind === "any") {
					next[j] = 1;
				} else if (token.kind === "char") {
					if (ch === token.value) next[j] = 1;
				} else {
					const has = token.chars.has(ch);
					if (token.negated ? !has : has) next[j] = 1;
				}
			}
		}
		dp = next;
	}
	return dp[n] === 1;
}

export function isUserDriveEnabled(ctx: JmapContext): Promise<boolean> {
	if (ctx.memo === null) return loadUserDriveEnabled(ctx);
	const memo = (ctx.memo ??= {});
	if (!memo.driveEnabled) {
		const pending = loadUserDriveEnabled(ctx);
		memo.driveEnabled = pending;
		pending.catch(() => {
			if (memo.driveEnabled === pending) memo.driveEnabled = undefined;
		});
	}
	return memo.driveEnabled;
}

async function loadUserDriveEnabled(ctx: JmapContext): Promise<boolean> {
	const [row] = await ctx.db
		.select({ driveEnabled: users.driveEnabled })
		.from(users)
		.where(eq(users.id, ctx.auth.userId))
		.limit(1);
	return row ? Boolean(row.driveEnabled) : false;
}

async function requireDriveEnabled(ctx: JmapContext): Promise<void> {
	if (!(await isUserDriveEnabled(ctx))) {
		throw new JmapError("forbidden", "Drive is disabled for this account");
	}
}

export function isValidFileNodeAccountId(ctx: JmapContext, accountId: unknown): boolean {
	if (accountId === undefined || accountId === null) return true;
	if (typeof accountId !== "string") return false;
	return accountId === ctx.accountId || isSharedDriveAccount(accountId, ctx.auth.userId);
}

function resolveDriveSpace(ctx: JmapContext, accountId: unknown): DriveSpace {
	if (accountId === undefined || accountId === null || accountId === ctx.accountId) {
		return { kind: "personal", accountId: ctx.accountId };
	}
	if (typeof accountId === "string" && isSharedDriveAccount(accountId, ctx.auth.userId)) {
		return { kind: "shared", accountId };
	}
	throw new JmapError("accountNotFound");
}

function toFileNode(
	row: DriveRow,
	parentId: string | null,
	role: DriveRole,
	shares: Record<string, JmapFileRights> | null,
): JmapFileNode {
	const isFolder = row.kind === "folder";
	const created = row.createdAt.toISOString();
	const modified = row.updatedAt.toISOString();
	return {
		id: row.id,
		parentId,
		blobId: isFolder ? null : driveBlobId(row.id),
		size: isFolder ? null : row.size,
		name: row.name,
		type: isFolder ? null : (row.contentType || "application/octet-stream"),
		nodeType: isFolder ? "directory" : "file",
		created,
		modified,
		accessed: modified,
		executable: false,
		isSubscribed: true,
		role: null,
		myRights: rightsForDriveRole(role),
		shareWith: role === "owner" ? shares : null,
	};
}

async function computeState(spaceKind: "personal" | "shared", nodes: ResolvedNode[]): Promise<string> {
	const summary = nodes
		.map(({ node }) => [
			node.id,
			node.parentId,
			node.nodeType,
			node.name,
			node.size,
			node.type,
			node.modified,
			node.myRights.mayModifyContent ? 1 : 0,
			node.shareWith
				? Object.entries(node.shareWith)
					.sort(([a], [b]) => a.localeCompare(b))
					.map(([uid, r]) => `${uid}:${r.mayModifyContent ? "w" : "r"}`)
					.join(",")
				: "",
		])
		.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
	const payload = JSON.stringify([spaceKind, summary]);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
	const hex = Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
	return `fn1:${hex}`;
}

async function loadSpaceSnapshot(ctx: JmapContext, space: DriveSpace): Promise<{ nodes: ResolvedNode[]; byId: Map<string, ResolvedNode>; state: string }> {
	if (space.kind === "personal") {
		const allOwned = await ctx.db
			.select()
			.from(driveItems)
			.where(and(eq(driveItems.ownerId, ctx.auth.userId), isNull(driveItems.uploadId)));
		const rowById = new Map(allOwned.map((row) => [row.id, row]));
		const hiddenCache = new Map<string, boolean>();

		const isTrashedOrHidden = (row: DriveRow): boolean => {
			if (row.trashedAt) return true;
			const visited: string[] = [];
			let parentId = row.parentId;
			let hidden = false;
			while (parentId && visited.length < DRIVE_MAX_DEPTH) {
				const cached = hiddenCache.get(parentId);
				if (cached !== undefined) {
					hidden = cached;
					break;
				}
				const parent = rowById.get(parentId);
				visited.push(parentId);
				if (!parent || parent.trashedAt) {
					hidden = true;
					break;
				}
				parentId = parent.parentId;
			}
			for (const id of visited) hiddenCache.set(id, hidden);
			return hidden;
		};

		const liveRows = allOwned.filter((row) => !isTrashedOrHidden(row));
		const sharesByItem = new Map<string, Record<string, JmapFileRights>>();
		const liveIds = liveRows.map((row) => row.id);
		for (let offset = 0; offset < liveIds.length; offset += 50) {
			const slice = liveIds.slice(offset, offset + 50);
			const rows = await ctx.db
				.select({ itemId: driveShares.itemId, userId: driveShares.userId, role: driveShares.role })
				.from(driveShares)
				.where(inArray(driveShares.itemId, slice));
			for (const share of rows) {
				const bucket = sharesByItem.get(share.itemId) ?? {};
				bucket[share.userId] = rightsForDriveRole(share.role as DriveRole);
				sharesByItem.set(share.itemId, bucket);
			}
		}

		const nodes: ResolvedNode[] = liveRows.map((row) => {
			const parentId = row.parentId && rowById.has(row.parentId) ? row.parentId : null;
			return {
				row,
				parentId,
				role: "owner",
				node: toFileNode(row, parentId, "owner", sharesByItem.get(row.id) ?? null),
			};
		});
		const byId = new Map(nodes.map((entry) => [entry.row.id, entry]));
		const state = await computeState("personal", nodes);
		return { nodes, byId, state };
	}

	// Shared space: items shared with the current user via driveShares, plus descendants of shared folders.
	const shareRows = await ctx.db
		.select({ item: driveItems, role: driveShares.role, ownerDriveEnabled: users.driveEnabled })
		.from(driveShares)
		.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
		.innerJoin(users, eq(driveItems.ownerId, users.id))
		.where(and(eq(driveShares.userId, ctx.auth.userId), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)));

	const rootEntries = new Map<string, { row: DriveRow; role: DriveRole }>();
	for (const entry of shareRows) {
		if (!entry.ownerDriveEnabled) continue;
		const chain = await getDriveChain(ctx.db, entry.item);
		if (chain.some((ancestor) => ancestor.trashedAt)) continue;
		const existing = rootEntries.get(entry.item.id);
		const role: DriveRole = existing?.role === "edit" || entry.role === "edit" ? "edit" : "view";
		rootEntries.set(entry.item.id, { row: entry.item, role });
	}

	const folderRootIds = [...rootEntries.values()].filter((e) => e.row.kind === "folder").map((e) => e.row.id);
	const rawDescendants = folderRootIds.length ? await collectDriveDescendants(ctx.db, folderRootIds) : [];

	const allSharedRows = new Map<string, DriveRow>();
	for (const { row } of rootEntries.values()) allSharedRows.set(row.id, row);
	for (const row of rawDescendants) {
		if (!row.uploadId) allSharedRows.set(row.id, row);
	}

	const resolved = new Map<string, ResolvedNode>();
	for (const { row, role } of rootEntries.values()) {
		resolved.set(row.id, {
			row,
			parentId: null,
			role,
			node: toFileNode(row, null, role, null),
		});
	}

	const resolveDescendant = (row: DriveRow): ResolvedNode | null => {
		const existing = resolved.get(row.id);
		if (existing) return existing;
		if (row.trashedAt || row.uploadId) return null;
		const chain: DriveRow[] = [row];
		let cursor = row;
		while (cursor.parentId && !resolved.has(cursor.parentId) && chain.length < DRIVE_MAX_DEPTH) {
			const parent = allSharedRows.get(cursor.parentId);
			if (!parent || parent.trashedAt || parent.uploadId) return null;
			chain.unshift(parent);
			cursor = parent;
		}
		if (!cursor.parentId) return null;
		const anchor = resolved.get(cursor.parentId);
		if (!anchor) return null;
		let parentRole = anchor.role;
		for (const step of chain) {
			const directShare = rootEntries.get(step.id);
			const role: DriveRole = parentRole === "edit" || directShare?.role === "edit" ? "edit" : "view";
			const parentId = directShare ? null : step.parentId;
			const entry: ResolvedNode = {
				row: step,
				parentId,
				role,
				node: toFileNode(step, parentId, role, null),
			};
			resolved.set(step.id, entry);
			parentRole = role;
		}
		return resolved.get(row.id) ?? null;
	};

	for (const row of rawDescendants) {
		resolveDescendant(row);
	}

	const nodes = [...resolved.values()];
	const state = await computeState("shared", nodes);
	return { nodes, byId: resolved, state };
}

export async function getFileNodeState(ctx: JmapContext, accountId?: string): Promise<string> {
	if (!(await isUserDriveEnabled(ctx))) return "fn1:disabled";
	const space = resolveDriveSpace(ctx, accountId);
	return (await loadSpaceSnapshot(ctx, space)).state;
}

function hasAncestor(node: JmapFileNode, ancestorId: string, byId: Map<string, ResolvedNode>): boolean {
	let parent = node.parentId;
	let depth = 0;
	while (parent && depth < DRIVE_MAX_DEPTH) {
		if (parent === ancestorId) return true;
		parent = byId.get(parent)?.node.parentId ?? null;
		depth += 1;
	}
	return false;
}

function matchesFilter(node: JmapFileNode, filter: unknown, byId: Map<string, ResolvedNode>): boolean {
	if (!filter || typeof filter !== "object") return true;
	const obj = filter as Record<string, unknown>;
	for (const key of Object.keys(obj)) {
		if (!KNOWN_FILENODE_FILTER_KEYS.has(key)) {
			throw unsupportedFilter(`Unsupported FileNode filter property: ${key}`);
		}
	}
	if (typeof obj.operator === "string") {
		const conditions = Array.isArray(obj.conditions) ? obj.conditions : [];
		if (obj.operator === "AND") return conditions.every((c) => matchesFilter(node, c, byId));
		if (obj.operator === "OR") return conditions.some((c) => matchesFilter(node, c, byId));
		if (obj.operator === "NOT") return !conditions.some((c) => matchesFilter(node, c, byId));
		throw unsupportedFilter(`Unsupported filter operator: ${obj.operator}`);
	}

	if ("parentId" in obj) {
		if (obj.parentId === null) {
			if (node.parentId !== null) return false;
		} else if (typeof obj.parentId === "string") {
			if (node.parentId !== obj.parentId) return false;
		}
	}
	if (typeof obj.isTopLevel === "boolean") {
		if ((node.parentId === null) !== obj.isTopLevel) return false;
	}
	if (typeof obj.hasParentId === "boolean") {
		if ((node.parentId !== null) !== obj.hasParentId) return false;
	}
	if (typeof obj.ancestorId === "string") {
		if (!hasAncestor(node, obj.ancestorId, byId)) return false;
	}
	if (typeof obj.nameMatch === "string") {
		if (!matchFileNodeGlob(obj.nameMatch, node.name)) return false;
	}
	if (typeof obj.name === "string") {
		if (!node.name.toLowerCase().includes(obj.name.toLowerCase())) return false;
	}
	if (typeof obj.nodeType === "string") {
		if (node.nodeType !== obj.nodeType) return false;
	}
	if (typeof obj.minSize === "number") {
		if (node.size === null || node.size < obj.minSize) return false;
	}
	if (typeof obj.maxSize === "number") {
		if (node.size === null || node.size > obj.maxSize) return false;
	}
	if (typeof obj.type === "string") {
		if (node.type !== obj.type) return false;
	}
	if (typeof obj.blobId === "string") {
		if (node.blobId !== obj.blobId) return false;
	}
	if (typeof obj.role === "string") {
		if (node.role !== obj.role) return false;
	}
	if (typeof obj.isSubscribed === "boolean") {
		if (node.isSubscribed !== obj.isSubscribed) return false;
	}
	if (typeof obj.executable === "boolean") {
		if (node.executable !== obj.executable) return false;
	}
	if (typeof obj.createdBefore === "string" && node.created >= obj.createdBefore) return false;
	if (typeof obj.createdAfter === "string" && node.created < obj.createdAfter) return false;
	if (typeof obj.modifiedBefore === "string" && node.modified >= obj.modifiedBefore) return false;
	if (typeof obj.modifiedAfter === "string" && node.modified < obj.modifiedAfter) return false;
	return true;
}

function compareNodes(a: JmapFileNode, b: JmapFileNode, sort: Array<{ property?: string; isAscending?: boolean }>): number {
	const comparators = sort.length ? sort : [{ property: "nodeType", isAscending: true }, { property: "name", isAscending: true }];
	for (const comp of comparators) {
		const dir = comp.isAscending === false ? -1 : 1;
		let cmp = 0;
		switch (comp.property) {
			case "name":
				cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name);
				break;
			case "size":
				cmp = (a.size ?? -1) - (b.size ?? -1);
				break;
			case "nodeType":
				// Directories first when ascending (matches Flectar desktop's local sort).
				cmp = (a.nodeType === "directory" ? 0 : 1) - (b.nodeType === "directory" ? 0 : 1);
				break;
			case "modified":
				cmp = a.modified.localeCompare(b.modified);
				break;
			case "created":
				cmp = a.created.localeCompare(b.created);
				break;
			default:
				break;
		}
		if (cmp !== 0) return cmp * dir;
	}
	return a.id.localeCompare(b.id);
}

function parseCollisionPolicy(value: unknown): CollisionPolicy {
	if (value === "rename" || value === "replace" || value === "newest" || value === "reject") return value;
	return "reject";
}

function namesEqual(a: string, b: string, caseInsensitive: boolean): boolean {
	return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function uniqueSiblingName(existingNames: string[], baseName: string, isFolder: boolean, caseInsensitive: boolean): string {
	const taken = (candidate: string) => existingNames.some((existing) => namesEqual(existing, candidate, caseInsensitive));
	if (!taken(baseName)) return baseName;
	const dot = !isFolder ? baseName.lastIndexOf(".") : -1;
	const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
	const ext = dot > 0 ? baseName.slice(dot) : "";
	for (let counter = 2; counter < 10_000; counter += 1) {
		const suffix = ` (${counter})`;
		const maxStemLen = Math.max(1, DRIVE_MAX_NAME_LENGTH - suffix.length - ext.length);
		const candidate = `${stem.slice(0, maxStemLen)}${suffix}${ext}`;
		if (!taken(candidate)) return candidate;
	}
	return `${stem.slice(0, 200)} (${Date.now()})${ext}`;
}

async function listLiveSiblings(ctx: JmapContext, ownerId: string, parentId: string | null): Promise<DriveRow[]> {
	return ctx.db
		.select()
		.from(driveItems)
		.where(
			and(
				eq(driveItems.ownerId, ownerId),
				parentId ? eq(driveItems.parentId, parentId) : isNull(driveItems.parentId),
				isNull(driveItems.trashedAt),
				isNull(driveItems.uploadId),
			),
		);
}

async function readBlobBytes(
	ctx: JmapContext,
	blobId: string,
): Promise<{ bytes: ArrayBuffer; contentType: string; uploadId?: string } | null> {
	const decoded = decodeBlobId(blobId);
	if (!decoded) return null;
	if (decoded.kind === "up") {
		const upload = await readUpload(ctx, decoded.id);
		if (!upload) return null;
		return { bytes: upload.content, contentType: upload.type, uploadId: decoded.id };
	}
	const blob = await readBlob(ctx, blobId);
	if (!blob) return null;
	if (blob.body instanceof ArrayBuffer) {
		return { bytes: blob.body, contentType: blob.type };
	}
	const bytes = await new Response(blob.body).arrayBuffer();
	return { bytes, contentType: blob.type };
}

function parseOptionalIsoDate(value: unknown, fallback: Date): Date {
	if (typeof value !== "string" || !value.trim()) return fallback;
	const parsed = new Date(value);
	return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

function parseShareRole(value: unknown): "view" | "edit" | null {
	if (!value || typeof value !== "object") return null;
	const rights = value as Record<string, unknown>;
	if (rights.mayRead === false && !rights.mayWrite && !rights.mayModifyContent && !rights.mayAddChildren && !rights.mayRename && !rights.mayDelete) {
		return null;
	}
	if (rights.mayWrite || rights.mayModifyContent || rights.mayAddChildren || rights.mayRename || rights.mayDelete) {
		return "edit";
	}
	return "view";
}

function unescapeJsonPointerSegment(segment: string): string {
	return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

function projectNode(node: JmapFileNode, properties: unknown): Record<string, unknown> {
	if (!Array.isArray(properties)) return node;
	const selected: Record<string, unknown> = { id: node.id };
	for (const prop of properties) {
		if (typeof prop === "string" && prop in node) {
			selected[prop] = node[prop as keyof JmapFileNode];
		}
	}
	return selected;
}

export async function fileNodeQuery(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	const space = resolveDriveSpace(ctx, args.accountId);
	const { nodes, byId, state } = await loadSpaceSnapshot(ctx, space);

	const filtered = nodes.map((entry) => entry.node).filter((node) => matchesFilter(node, args.filter, byId));
	const sort = Array.isArray(args.sort) ? (args.sort as Array<{ property?: string; isAscending?: boolean }>) : [];
	filtered.sort((a, b) => compareNodes(a, b, sort));

	const rawPosition = typeof args.position === "number" && Number.isFinite(args.position) ? Math.floor(args.position) : 0;
	const position = Math.max(0, rawPosition);
	const rawLimit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.floor(args.limit) : LIMITS.maxQueryLimit;
	const limit = Math.max(0, Math.min(rawLimit, LIMITS.maxQueryLimit));
	const page = filtered.slice(position, position + limit);

	return {
		accountId: space.accountId,
		queryState: state,
		canCalculateChanges: false,
		position,
		ids: page.map((node) => node.id),
		total: filtered.length,
	};
}

export async function fileNodeGet(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	const space = resolveDriveSpace(ctx, args.accountId);
	const { nodes, byId, state } = await loadSpaceSnapshot(ctx, space);

	if (args.ids === null || args.ids === undefined) {
		return {
			accountId: space.accountId,
			state,
			list: nodes.slice(0, LIMITS.maxObjectsInGet).map((entry) => projectNode(entry.node, args.properties)),
			notFound: [],
		};
	}
	if (!Array.isArray(args.ids)) throw invalidArguments("ids must be an array or null");
	if (args.ids.length > LIMITS.maxObjectsInGet) {
		throw new JmapError("requestTooLarge", "Too many FileNode ids requested");
	}

	const list: Record<string, unknown>[] = [];
	const notFound: string[] = [];
	for (const rawId of args.ids) {
		const id = String(rawId);
		const entry = byId.get(id);
		if (entry) list.push(projectNode(entry.node, args.properties));
		else notFound.push(id);
	}
	return { accountId: space.accountId, state, list, notFound };
}

export async function fileNodeChanges(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	const space = resolveDriveSpace(ctx, args.accountId);
	const state = (await loadSpaceSnapshot(ctx, space)).state;
	if (typeof args.sinceState === "string" && args.sinceState === state) {
		return {
			accountId: space.accountId,
			oldState: state,
			newState: state,
			hasMoreChanges: false,
			created: [],
			updated: [],
			destroyed: [],
		};
	}
	return { type: "cannotCalculateChanges", description: "File storage state changed; reload directory." };
}

export async function fileNodeQueryChanges(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	resolveDriveSpace(ctx, args.accountId);
	return { type: "cannotCalculateChanges", description: "File query cannot calculate incremental changes; reload query." };
}

export async function fileNodeSet(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	const space = resolveDriveSpace(ctx, args.accountId);
	const oldState = (await loadSpaceSnapshot(ctx, space)).state;
	if (typeof args.ifInState === "string" && args.ifInState !== oldState) {
		return { type: "stateMismatch", description: "Storage changed before this update ran" };
	}

	const createMap = args.create && typeof args.create === "object" && !Array.isArray(args.create)
		? (args.create as Record<string, Record<string, unknown>>)
		: {};
	const updateMap = args.update && typeof args.update === "object" && !Array.isArray(args.update)
		? (args.update as Record<string, Record<string, unknown>>)
		: {};
	const destroyList = Array.isArray(args.destroy) ? args.destroy.map(String) : [];

	const totalOps = Object.keys(createMap).length + Object.keys(updateMap).length + destroyList.length;
	if (totalOps > LIMITS.maxObjectsInSet) {
		throw new JmapError("requestTooLarge", "Too many objects in FileNode/set");
	}

	const policy = parseCollisionPolicy(args.onExists);
	const caseInsensitive = Boolean(args.compareCaseInsensitively);
	const removeChildren = Boolean(args.onDestroyRemoveChildren);

	const created: Record<string, JmapFileNode> = {};
	const updated: Record<string, Record<string, unknown> | null> = {};
	const destroyed: string[] = [];
	const notCreated: Record<string, JmapSetError> = {};
	const notUpdated: Record<string, JmapSetError> = {};
	const notDestroyed: Record<string, JmapSetError> = {};
	const localCreatedIds: Record<string, string> = {};
	const uploadsToDelete = new Set<string>();

	// 1. CREATE
	for (const [cid, spec] of Object.entries(createMap)) {
		if (!spec || typeof spec !== "object") {
			notCreated[cid] = { type: "invalidProperties", description: "Invalid FileNode creation object" };
			continue;
		}
		const validatedName = validateFileNodeName(spec.name);
		if (!validatedName) {
			notCreated[cid] = { type: "invalidProperties", properties: ["name"], description: "Enter a valid file or folder name" };
			continue;
		}

		let ownerId = ctx.auth.userId;
		let realParentId: string | null = null;
		let parentRole: DriveRole = "owner";
		const rawParent = spec.parentId;
		if (rawParent !== undefined && rawParent !== null) {
			if (typeof rawParent !== "string" || !rawParent) {
				notCreated[cid] = { type: "invalidProperties", properties: ["parentId"] };
				continue;
			}
			const resolvedParentId = rawParent.startsWith("#")
				? (localCreatedIds[rawParent.slice(1)] ?? ctx.createdIds[rawParent.slice(1)] ?? "")
				: rawParent;
			if (!resolvedParentId) {
				notCreated[cid] = { type: "invalidProperties", properties: ["parentId"], description: "Parent folder creation reference failed" };
				continue;
			}
			const parent = await getDriveItem(ctx.db, resolvedParentId);
			const role = parent?.kind === "folder" ? await getDriveRole(ctx.db, ctx.auth.userId, parent) : null;
			if (!parent || !canEditDrive(role)) {
				notCreated[cid] = { type: parent ? "forbidden" : "notFound", description: "Destination folder is unavailable" };
				continue;
			}
			const chain = await getDriveChain(ctx.db, parent);
			if (chain.length >= DRIVE_MAX_DEPTH) {
				notCreated[cid] = { type: "invalidProperties", properties: ["parentId"], description: "Folder nesting is too deep" };
				continue;
			}
			realParentId = parent.id;
			ownerId = parent.ownerId;
			parentRole = role!;
		} else if (space.kind === "shared") {
			notCreated[cid] = { type: "forbidden", description: "Cannot create top-level items in Shared with me" };
			continue;
		}

		const isFolder = spec.blobId === undefined || spec.blobId === null;
		const now = new Date();
		const createdAt = parseOptionalIsoDate(spec.created, now);
		const updatedAt = parseOptionalIsoDate(spec.modified, now);

		const siblings = await listLiveSiblings(ctx, ownerId, realParentId);
		const collision = siblings.find((item) => namesEqual(item.name, validatedName, caseInsensitive));
		let finalName = validatedName;
		if (collision) {
			if (policy === "reject") {
				notCreated[cid] = { type: "alreadyExists", description: "An item with that name already exists" };
				continue;
			}
			if (policy === "rename") {
				finalName = uniqueSiblingName(siblings.map((s) => s.name), validatedName, isFolder, caseInsensitive);
			} else if (policy === "newest") {
				if (updatedAt.getTime() <= collision.updatedAt.getTime()) {
					// Destination is at least as new; keep existing node untouched.
					localCreatedIds[cid] = collision.id;
					ctx.createdIds[cid] = collision.id;
					created[cid] = toFileNode(collision, realParentId, parentRole, null);
					continue;
				}
				if ((collision.kind === "folder") !== isFolder) {
					notCreated[cid] = { type: "alreadyExists", description: "Cannot replace a folder with a file or vice versa" };
					continue;
				}
				await deleteDriveItems(ctx.env, [collision]);
			} else if (policy === "replace") {
				if ((collision.kind === "folder") !== isFolder) {
					notCreated[cid] = { type: "alreadyExists", description: "Cannot replace a folder with a file or vice versa" };
					continue;
				}
				await deleteDriveItems(ctx.env, [collision]);
			}
		}

		if (isFolder) {
			const id = newId("drv");
			const row: DriveRow = {
				id,
				ownerId,
				parentId: realParentId,
				kind: "folder",
				name: finalName,
				r2Key: null,
				size: 0,
				contentType: "application/x-directory",
				uploadId: null,
				uploadPartSize: null,
				uploadFingerprint: null,
				linkToken: null,
				trashedAt: null,
				createdAt,
				updatedAt,
			};
			await ctx.db.insert(driveItems).values(row);
			localCreatedIds[cid] = id;
			ctx.createdIds[cid] = id;
			created[cid] = toFileNode(row, realParentId, parentRole, null);
			continue;
		}

		if (typeof spec.blobId !== "string" || !spec.blobId) {
			notCreated[cid] = { type: "invalidProperties", properties: ["blobId"] };
			continue;
		}
		const payload = await readBlobBytes(ctx, spec.blobId);
		if (!payload) {
			notCreated[cid] = { type: "blobNotFound", description: "Uploaded file data was not found" };
			continue;
		}
		const limit = await getDriveStorageLimit(ctx.env);
		if (limit !== null && (await getDriveStorageUsed(ctx.db, ownerId)) + payload.bytes.byteLength > limit) {
			notCreated[cid] = { type: "overQuota", description: "Not enough Drive storage left for this file" };
			continue;
		}

		const id = newId("drv");
		const key = driveObjectKey(ownerId, id);
		const contentType = typeof spec.type === "string" && spec.type.trim()
			? spec.type.trim().slice(0, 255)
			: (payload.contentType || "application/octet-stream").slice(0, 255);
		const row: DriveRow = {
			id,
			ownerId,
			parentId: realParentId,
			kind: "file",
			name: finalName,
			r2Key: key,
			size: payload.bytes.byteLength,
			contentType,
			uploadId: null,
			uploadPartSize: null,
			uploadFingerprint: null,
			linkToken: null,
			trashedAt: null,
			createdAt,
			updatedAt,
		};
		await ctx.env.BUCKET.put(key, payload.bytes, { httpMetadata: { contentType } });
		try {
			await ctx.db.insert(driveItems).values(row);
		} catch (error) {
			await ctx.env.BUCKET.delete(key).catch(() => undefined);
			throw error;
		}
		if (payload.uploadId) uploadsToDelete.add(payload.uploadId);
		localCreatedIds[cid] = id;
		ctx.createdIds[cid] = id;
		created[cid] = toFileNode(row, realParentId, parentRole, null);
	}

	// 2. UPDATE
	for (const [id, patch] of Object.entries(updateMap)) {
		if (!patch || typeof patch !== "object") {
			notUpdated[id] = { type: "invalidProperties" };
			continue;
		}
		const item = await getDriveItem(ctx.db, id);
		if (!item || item.uploadId) {
			notUpdated[id] = { type: "notFound" };
			continue;
		}
		const role = await getDriveRole(ctx.db, ctx.auth.userId, item);
		if (!role) {
			notUpdated[id] = { type: "notFound" };
			continue;
		}

		// Handle sharing patches (`shareWith/<principalId>` or `shareWith`).
		const sharePatches = Object.entries(patch).filter(([key]) => key === "shareWith" || key.startsWith("shareWith/"));
		const otherKeys = Object.keys(patch).filter((key) => key !== "shareWith" && !key.startsWith("shareWith/"));

		if (sharePatches.length > 0 && role !== "owner") {
			notUpdated[id] = { type: "forbidden", description: "Only the owner can change sharing" };
			continue;
		}
		if (otherKeys.length > 0 && !canEditDrive(role)) {
			notUpdated[id] = { type: "forbidden", description: "You do not have permission to edit this item" };
			continue;
		}

		let targetName = item.name;
		let targetParentId = item.parentId;
		let targetOwnerId = item.ownerId;
		let dbPatch: Partial<typeof driveItems.$inferInsert> = {};
		let serverUpdates: Record<string, unknown> | null = null;
		let failed: JmapSetError | null = null;

		if ("name" in patch) {
			const validated = validateFileNodeName(patch.name);
			if (!validated) {
				notUpdated[id] = { type: "invalidProperties", properties: ["name"], description: "Invalid file name" };
				continue;
			}
			targetName = validated;
		}

		if ("parentId" in patch) {
			if (patch.parentId === null) {
				if (item.ownerId !== ctx.auth.userId) {
					notUpdated[id] = { type: "forbidden", description: "Shared items cannot be moved to top level" };
					continue;
				}
				targetParentId = null;
				targetOwnerId = ctx.auth.userId;
			} else if (typeof patch.parentId === "string" && patch.parentId) {
				const resolvedParentId = patch.parentId.startsWith("#")
					? (localCreatedIds[patch.parentId.slice(1)] ?? ctx.createdIds[patch.parentId.slice(1)] ?? "")
					: patch.parentId;
				const dest = resolvedParentId ? await getDriveItem(ctx.db, resolvedParentId) : null;
				const destRole = dest?.kind === "folder" ? await getDriveRole(ctx.db, ctx.auth.userId, dest) : null;
				if (!dest || !canEditDrive(destRole)) {
					notUpdated[id] = { type: dest ? "forbidden" : "notFound", description: "Destination folder is unavailable" };
					continue;
				}
				const destChain = await getDriveChain(ctx.db, dest);
				if (destChain.length >= DRIVE_MAX_DEPTH) {
					notUpdated[id] = { type: "invalidProperties", properties: ["parentId"], description: "Folder nesting is too deep" };
					continue;
				}
				if (item.kind === "folder" && destChain.some((ancestor) => ancestor.id === item.id)) {
					notUpdated[id] = { type: "invalidProperties", properties: ["parentId"], description: "A folder cannot be moved into itself" };
					continue;
				}
				if (dest.ownerId !== item.ownerId) {
					notUpdated[id] = { type: "forbidden", description: "Cannot move items across different owners" };
					continue;
				}
				targetParentId = dest.id;
				targetOwnerId = dest.ownerId;
			} else {
				notUpdated[id] = { type: "invalidProperties", properties: ["parentId"] };
				continue;
			}
		}

		if ("name" in patch || "parentId" in patch) {
			const siblings = (await listLiveSiblings(ctx, targetOwnerId, targetParentId)).filter((sibling) => sibling.id !== item.id);
			const collision = siblings.find((sibling) => namesEqual(sibling.name, targetName, caseInsensitive));
			if (collision) {
				if (policy === "reject") {
					notUpdated[id] = { type: "alreadyExists", description: "An item with that name already exists" };
					continue;
				}
				if (policy === "rename") {
					targetName = uniqueSiblingName(siblings.map((s) => s.name), targetName, item.kind === "folder", caseInsensitive);
					serverUpdates = { ...(serverUpdates ?? {}), name: targetName };
				} else if (policy === "replace" || policy === "newest") {
					if (policy === "newest" && item.updatedAt.getTime() <= collision.updatedAt.getTime()) {
						notUpdated[id] = { type: "alreadyExists", description: "Destination item is newer" };
						continue;
					}
					if (collision.kind !== item.kind) {
						notUpdated[id] = { type: "alreadyExists", description: "Cannot replace a folder with a file or vice versa" };
						continue;
					}
					await deleteDriveItems(ctx.env, [collision]);
				}
			}
			dbPatch.name = targetName;
			dbPatch.parentId = targetParentId;
		}

		if ("blobId" in patch) {
			if (item.kind !== "file" || typeof patch.blobId !== "string" || !patch.blobId) {
				notUpdated[id] = { type: "invalidProperties", properties: ["blobId"] };
				continue;
			}
			const payload = await readBlobBytes(ctx, patch.blobId);
			if (!payload) {
				notUpdated[id] = { type: "blobNotFound", description: "Replacement blob was not found" };
				continue;
			}
			const limit = await getDriveStorageLimit(ctx.env);
			if (limit !== null) {
				const used = await getDriveStorageUsed(ctx.db, item.ownerId);
				if (used - item.size + payload.bytes.byteLength > limit) {
					notUpdated[id] = { type: "overQuota", description: "Not enough Drive storage left for this file" };
					continue;
				}
			}
			const contentType = typeof patch.type === "string" && patch.type.trim()
				? patch.type.trim().slice(0, 255)
				: (payload.contentType || item.contentType || "application/octet-stream").slice(0, 255);
			const newKey = driveObjectKey(item.ownerId, item.id);
			const previousKey = item.r2Key;
			await ctx.env.BUCKET.put(newKey, payload.bytes, { httpMetadata: { contentType } });
			dbPatch.r2Key = newKey;
			dbPatch.size = payload.bytes.byteLength;
			dbPatch.contentType = contentType;
			if (payload.uploadId) uploadsToDelete.add(payload.uploadId);
			if (previousKey && previousKey !== newKey) {
				await deleteUnreferencedObjects(ctx.env, ctx.db, [previousKey], { driveItemIds: [item.id] }).catch(() => undefined);
			}
			serverUpdates = { ...(serverUpdates ?? {}), blobId: driveBlobId(item.id), size: payload.bytes.byteLength, type: contentType };
		} else if (typeof patch.type === "string" && patch.type.trim() && item.kind === "file") {
			dbPatch.contentType = patch.type.trim().slice(0, 255);
		}

		if (typeof patch.created === "string") {
			dbPatch.createdAt = parseOptionalIsoDate(patch.created, item.createdAt);
		}
		if (typeof patch.modified === "string") {
			dbPatch.updatedAt = parseOptionalIsoDate(patch.modified, new Date());
		} else if (otherKeys.length > 0) {
			dbPatch.updatedAt = new Date();
		}

		// Apply share patches.
		for (const [key, value] of sharePatches) {
			if (key === "shareWith") {
				if (value === null) {
					await ctx.db.delete(driveShares).where(eq(driveShares.itemId, item.id));
				} else if (typeof value === "object") {
					const entries = Object.entries(value as Record<string, unknown>);
					await ctx.db.delete(driveShares).where(eq(driveShares.itemId, item.id));
					for (const [targetUserId, rawRights] of entries) {
						const shareRole = parseShareRole(rawRights);
						if (!shareRole || targetUserId === item.ownerId) continue;
						const [targetUser] = await ctx.db.select({ id: users.id }).from(users).where(and(eq(users.id, targetUserId), eq(users.disabled, false), isNull(users.deletedAt))).limit(1);
						if (!targetUser) {
							failed = { type: "invalidProperties", properties: ["shareWith"], description: "Unknown recipient" };
							break;
						}
						await ctx.db.insert(driveShares).values({ id: newId("dshr"), itemId: item.id, userId: targetUser.id, role: shareRole }).onConflictDoUpdate({ target: [driveShares.itemId, driveShares.userId], set: { role: shareRole } });
					}
				}
			} else {
				const targetUserId = unescapeJsonPointerSegment(key.slice("shareWith/".length));
				if (!targetUserId || targetUserId === item.ownerId) {
					failed = { type: "invalidProperties", properties: [key], description: "Invalid share recipient" };
					break;
				}
				if (value === null) {
					await ctx.db.delete(driveShares).where(and(eq(driveShares.itemId, item.id), eq(driveShares.userId, targetUserId)));
				} else {
					const shareRole = parseShareRole(value);
					if (!shareRole) {
						await ctx.db.delete(driveShares).where(and(eq(driveShares.itemId, item.id), eq(driveShares.userId, targetUserId)));
					} else {
						const [targetUser] = await ctx.db.select({ id: users.id }).from(users).where(and(eq(users.id, targetUserId), eq(users.disabled, false), isNull(users.deletedAt))).limit(1);
						if (!targetUser) {
							failed = { type: "invalidProperties", properties: [key], description: "Recipient account not found" };
							break;
						}
						await ctx.db.insert(driveShares).values({ id: newId("dshr"), itemId: item.id, userId: targetUser.id, role: shareRole }).onConflictDoUpdate({ target: [driveShares.itemId, driveShares.userId], set: { role: shareRole } });
					}
				}
			}
			if (failed) break;
		}
		if (failed) {
			notUpdated[id] = failed;
			continue;
		}

		if (Object.keys(dbPatch).length > 0) {
			if (!dbPatch.updatedAt) dbPatch.updatedAt = new Date();
			await ctx.db.update(driveItems).set(dbPatch).where(eq(driveItems.id, item.id));
		}
		updated[id] = serverUpdates;
	}

	// 3. DESTROY
	for (const id of destroyList) {
		const item = await getDriveItem(ctx.db, id);
		if (!item || item.uploadId) {
			notDestroyed[id] = { type: "notFound" };
			continue;
		}
		const role = await getDriveRole(ctx.db, ctx.auth.userId, item);
		if (!role || !canEditDrive(role)) {
			notDestroyed[id] = { type: role ? "forbidden" : "notFound" };
			continue;
		}
		if (item.kind === "folder" && !removeChildren) {
			const children = await listLiveSiblings(ctx, item.ownerId, item.id);
			if (children.length > 0) {
				notDestroyed[id] = { type: "nodeHasChildren", description: "Folder is not empty" };
				continue;
			}
		}
		await deleteDriveItems(ctx.env, [item]);
		destroyed.push(id);
	}

	for (const uploadId of uploadsToDelete) {
		await deleteUpload(ctx, uploadId).catch(() => undefined);
	}

	const newState = (await loadSpaceSnapshot(ctx, space)).state;
	return {
		accountId: space.accountId,
		oldState,
		newState,
		created,
		updated,
		destroyed,
		notCreated,
		notUpdated,
		notDestroyed,
	};
}

export async function fileNodeCopy(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	const destSpace = resolveDriveSpace(ctx, args.accountId);
	const fromSpace = resolveDriveSpace(ctx, args.fromAccountId);

	const fromSnapshot = await loadSpaceSnapshot(ctx, fromSpace);
	const destSnapshot = await loadSpaceSnapshot(ctx, destSpace);
	if (typeof args.ifFromInState === "string" && args.ifFromInState !== fromSnapshot.state) {
		return { type: "fromStateMismatch" };
	}
	if (typeof args.ifInState === "string" && args.ifInState !== destSnapshot.state) {
		return { type: "stateMismatch" };
	}

	const createSpec = args.create && typeof args.create === "object" && !Array.isArray(args.create)
		? (args.create as Record<string, Record<string, unknown>>)
		: {};
	const setCreate: Record<string, Record<string, unknown>> = {};
	const notCreated: Record<string, JmapSetError> = {};
	const sourceIdsToDestroy: string[] = [];

	for (const [sourceId, override] of Object.entries(createSpec)) {
		const source = fromSnapshot.byId.get(sourceId);
		if (!source) {
			notCreated[sourceId] = { type: "notFound", description: "Source item not found" };
			continue;
		}
		const name = typeof override?.name === "string" && override.name ? override.name : source.row.name;
		const parentId = override && "parentId" in override ? override.parentId : null;
		setCreate[sourceId] = {
			name,
			parentId,
			blobId: source.row.kind === "folder" ? null : driveBlobId(source.row.id),
			type: source.row.kind === "folder" ? null : source.row.contentType,
			created: source.row.createdAt.toISOString(),
			modified: source.row.updatedAt.toISOString(),
		};
		sourceIdsToDestroy.push(source.row.id);
	}

	const setResult = await fileNodeSet(ctx, {
		accountId: destSpace.accountId,
		create: setCreate,
		onExists: args.onExists,
		compareCaseInsensitively: args.compareCaseInsensitively,
	});
	if ("type" in setResult && typeof setResult.type === "string" && !("accountId" in setResult)) {
		return setResult;
	}

	const created = (setResult.created ?? {}) as Record<string, JmapFileNode>;
	const mergedNotCreated = { ...notCreated, ...((setResult.notCreated ?? {}) as Record<string, JmapSetError>) };
	if (args.onSuccessDestroyOriginal === true) {
		for (const sourceId of sourceIdsToDestroy) {
			if (!created[sourceId]) continue;
			const source = await getDriveItem(ctx.db, sourceId);
			if (!source) continue;
			const role = await getDriveRole(ctx.db, ctx.auth.userId, source);
			if (canEditDrive(role)) {
				await deleteDriveItems(ctx.env, [source]);
			}
		}
	}

	return {
		fromAccountId: fromSpace.accountId,
		accountId: destSpace.accountId,
		oldState: destSnapshot.state,
		newState: setResult.newState,
		created,
		notCreated: mergedNotCreated,
	};
}

export async function quotaQuery(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	if (args.accountId !== undefined && args.accountId !== ctx.accountId) {
		throw new JmapError("accountNotFound");
	}
	const [used, limit] = await Promise.all([
		getDriveStorageUsed(ctx.db, ctx.auth.userId),
		getDriveStorageLimit(ctx.env),
	]);
	const state = `q1:${used}:${limit ?? "unlimited"}`;
	return {
		accountId: ctx.accountId,
		queryState: state,
		canCalculateChanges: false,
		position: 0,
		ids: ["drive-octets"],
		total: 1,
	};
}

export async function quotaGet(ctx: JmapContext, args: Record<string, unknown>) {
	await requireDriveEnabled(ctx);
	if (args.accountId !== undefined && args.accountId !== ctx.accountId) {
		throw new JmapError("accountNotFound");
	}
	const [used, limit] = await Promise.all([
		getDriveStorageUsed(ctx.db, ctx.auth.userId),
		getDriveStorageLimit(ctx.env),
	]);
	const state = `q1:${used}:${limit ?? "unlimited"}`;
	const quota = {
		id: "drive-octets",
		resourceType: "octets",
		used,
		...(limit !== null ? { hardLimit: limit } : {}),
		scope: "account",
		name: "ClipSync Drive",
		description: "ClipSync Cloud Drive storage quota",
		dataTypes: ["FileNode"],
	};

	if (Array.isArray(args.ids)) {
		const list: typeof quota[] = [];
		const notFound: string[] = [];
		for (const rawId of args.ids) {
			const id = String(rawId);
			if (id === quota.id) list.push(quota);
			else notFound.push(id);
		}
		return { accountId: ctx.accountId, state, list, notFound };
	}
	return { accountId: ctx.accountId, state, list: [quota], notFound: [] };
}

export async function principalQuery(ctx: JmapContext, args: Record<string, unknown>) {
	if (args.accountId !== undefined && args.accountId !== ctx.accountId) {
		throw new JmapError("accountNotFound");
	}
	const filter = args.filter && typeof args.filter === "object" ? (args.filter as Record<string, unknown>) : {};
	const text = typeof filter.text === "string" ? filter.text.trim().toLowerCase() : "";
	const emailFilter = typeof filter.email === "string" ? filter.email.trim().toLowerCase() : "";
	const nameFilter = typeof filter.name === "string" ? filter.name.trim().toLowerCase() : "";

	const rows = await ctx.db
		.select({ id: users.id, email: users.email, name: users.name })
		.from(users)
		.where(and(eq(users.disabled, false), isNull(users.deletedAt)))
		.limit(500);

	const matches = rows.filter((user) => {
		const email = user.email.toLowerCase();
		const name = (user.name || "").toLowerCase();
		if (text && !email.includes(text) && !name.includes(text)) return false;
		if (emailFilter && !email.includes(emailFilter)) return false;
		if (nameFilter && !name.includes(nameFilter)) return false;
		return true;
	});

	const rawLimit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.floor(args.limit) : 100;
	const limit = Math.max(0, Math.min(rawLimit, LIMITS.maxQueryLimit));
	const rawPosition = typeof args.position === "number" && Number.isFinite(args.position) ? Math.floor(args.position) : 0;
	const position = Math.max(0, rawPosition);
	const page = matches.slice(position, position + limit);

	return {
		accountId: ctx.accountId,
		queryState: `p1:${matches.length}`,
		canCalculateChanges: false,
		position,
		ids: page.map((u) => u.id),
		total: matches.length,
	};
}

export async function principalGet(ctx: JmapContext, args: Record<string, unknown>) {
	if (args.accountId !== undefined && args.accountId !== ctx.accountId) {
		throw new JmapError("accountNotFound");
	}
	const requestedIds = Array.isArray(args.ids) ? args.ids.map(String) : null;
	if (requestedIds && requestedIds.length > LIMITS.maxObjectsInGet) {
		throw new JmapError("requestTooLarge", "Too many Principal ids requested");
	}

	const rows = requestedIds === null
		? await ctx.db
			.select({ id: users.id, email: users.email, name: users.name })
			.from(users)
			.where(and(eq(users.disabled, false), isNull(users.deletedAt)))
			.limit(LIMITS.maxObjectsInGet)
		: requestedIds.length === 0
			? []
			: await ctx.db
				.select({ id: users.id, email: users.email, name: users.name })
				.from(users)
				.where(and(inArray(users.id, requestedIds), eq(users.disabled, false), isNull(users.deletedAt)));

	const byId = new Map(rows.map((u) => [u.id, u]));
	const toPrincipal = (u: { id: string; email: string; name: string }) => ({
		id: u.id,
		type: "individual",
		name: u.name || u.email,
		email: u.email,
		description: null,
		capabilities: {},
	});

	if (requestedIds === null) {
		return { accountId: ctx.accountId, state: `p1:${rows.length}`, list: rows.map(toPrincipal), notFound: [] };
	}
	const list: ReturnType<typeof toPrincipal>[] = [];
	const notFound: string[] = [];
	for (const id of requestedIds) {
		const found = byId.get(id);
		if (found) list.push(toPrincipal(found));
		else notFound.push(id);
	}
	return { accountId: ctx.accountId, state: `p1:${list.length}`, list, notFound };
}

export async function shareNotificationQuery(ctx: JmapContext, args: Record<string, unknown>) {
	if (args.accountId !== undefined && args.accountId !== ctx.accountId) {
		throw new JmapError("accountNotFound");
	}
	const rows = await ctx.db
		.select({ id: driveShares.id })
		.from(driveShares)
		.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
		.where(and(eq(driveShares.userId, ctx.auth.userId), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
		.orderBy(desc(driveShares.createdAt))
		.limit(100);
	return {
		accountId: ctx.accountId,
		queryState: `sn1:${rows.length}`,
		canCalculateChanges: false,
		position: 0,
		ids: rows.map((r) => r.id),
		total: rows.length,
	};
}

export async function shareNotificationGet(ctx: JmapContext, args: Record<string, unknown>) {
	if (args.accountId !== undefined && args.accountId !== ctx.accountId) {
		throw new JmapError("accountNotFound");
	}
	const requestedIds = Array.isArray(args.ids) ? args.ids.map(String) : null;
	const rows = await ctx.db
		.select({
			id: driveShares.id,
			createdAt: driveShares.createdAt,
			role: driveShares.role,
			itemId: driveItems.id,
			itemName: driveItems.name,
			ownerId: users.id,
			ownerName: users.name,
			ownerEmail: users.email,
		})
		.from(driveShares)
		.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
		.innerJoin(users, eq(driveItems.ownerId, users.id))
		.where(and(eq(driveShares.userId, ctx.auth.userId), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
		.orderBy(desc(driveShares.createdAt))
		.limit(100);

	const sharedAccount = sharedDriveAccountId(ctx.accountId);
	const toNotification = (row: (typeof rows)[number]) => ({
		id: row.id,
		created: row.createdAt.toISOString(),
		changedBy: {
			name: row.ownerName || row.ownerEmail,
			email: row.ownerEmail,
			principalId: row.ownerId,
		},
		objectType: "FileNode",
		objectAccountId: sharedAccount,
		objectId: row.itemId,
		name: row.itemName,
		oldRights: null,
		newRights: rightsForDriveRole(row.role as DriveRole),
	});

	const state = `sn1:${rows.length}`;
	if (requestedIds === null) {
		return { accountId: ctx.accountId, state, list: rows.map(toNotification), notFound: [] };
	}
	const byId = new Map(rows.map((r) => [r.id, r]));
	const list: ReturnType<typeof toNotification>[] = [];
	const notFound: string[] = [];
	for (const id of requestedIds) {
		const row = byId.get(id);
		if (row) list.push(toNotification(row));
		else notFound.push(id);
	}
	return { accountId: ctx.accountId, state, list, notFound };
}

export async function shareNotificationSet(ctx: JmapContext, args: Record<string, unknown>) {
	if (args.accountId !== undefined && args.accountId !== ctx.accountId) {
		throw new JmapError("accountNotFound");
	}
	const destroy = Array.isArray(args.destroy) ? args.destroy.map(String) : [];
	return {
		accountId: ctx.accountId,
		oldState: typeof args.ifInState === "string" ? args.ifInState : "sn1:0",
		newState: "sn1:0",
		destroyed: destroy,
		notDestroyed: {},
	};
}
