import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-imap-client-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { createImapBackend, mailboxIdForSender } from "./src/lib/mail/client-backend.ts";
			export { evaluateImapSearch } from "./server/runtime/imap-session.ts";
		`,
		resolveDir: root,
		sourcefile: "imap-client-entry.ts",
	},
	outfile: join(outDir, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	alias: { "cloudflare:workers": "./server/runtime/cloudflare-workers.ts" },
	logLevel: "silent",
});

const { SqliteDatabase, applyMigrations, createImapBackend, mailboxIdForSender, evaluateImapSearch } = await import(
	pathToFileURL(join(outDir, "entry.mjs")).href
);

function message(from) {
	return {
		uid: 1,
		id: "m",
		writable: true,
		flags: [],
		date: new Date("2026-01-01T00:00:00Z"),
		subject: "Hello",
		from,
		to: "sam@one.test",
		cc: null,
		text: "body",
		messageId: null,
		inReplyTo: null,
		raw: async () => new Uint8Array(),
	};
}

test("a search key the server does not understand matches nothing", () => {
	const ada = message("Ada <ada@one.test>");
	const bob = message("Bob <bob@one.test>");
	assert.equal(evaluateImapSearch([ada], ada, 1, ["FROM", "ada"], false), true);
	assert.equal(evaluateImapSearch([bob], bob, 1, ["FROM", "ada"], false), false);
	assert.equal(evaluateImapSearch([ada], ada, 1, ["SUBJECT", "missing"], false), false);
	assert.equal(evaluateImapSearch([ada], ada, 1, ["KEYWORD"], false), "bad");
});

async function fixture(t) {
	const database = new SqliteDatabase(":memory:");
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	database.db.exec(`
		INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES
			('owner', 'support@one.test', 'hash', 'Owner', 'user', 1),
			('sam', 'sam@one.test', 'hash', 'Sam', 'user', 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES
			('one', 'owner', 'one.test', 'zone-one', 'active', 1),
			('two', 'owner', 'two.test', 'zone-two', 'active', 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, display_name, type, use_all_domains, disabled, created_at) VALUES
			('m-support', 'owner', 'one', 'support', 'Support', 'shared', 1, 0, 1);
		INSERT INTO mailbox_access (id, mailbox_id, user_id, permission, created_by_user_id, created_at)
			VALUES ('grant', 'm-support', 'sam', 'read_only', 'owner', 1);
		INSERT INTO folders (id, user_id, mailbox_id, name, created_at) VALUES ('projects', 'owner', 'm-support', 'Projects', 1);
		INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, text_body, status, folder_id, created_at) VALUES
			('inbox-1', 'owner', 'm-support', 'inbound', 'ada@one.test', 'support@one.test', 'Inbox', 'one', 'received', NULL, 1),
			('filed', 'owner', 'm-support', 'outbound', 'support@one.test', 'ada@one.test', 'Filed', 'sent copy', 'sent', 'projects', 2);
	`);
	const objects = new Map();
	const env = {
		DB: database,
		MAILFLARE_RUNTIME: "node",
		BUCKET: {
			async put(key, body) { objects.set(key, body); },
			async get(key) {
				const body = objects.get(key);
				return body ? { arrayBuffer: async () => body, text: async () => "" } : null;
			},
			async delete(key) { objects.delete(key); },
		},
	};
	const owner = { userId: "owner", email: "support@one.test", role: "user", mailboxIds: null };
	const sam = { userId: "sam", email: "sam@one.test", role: "user", mailboxIds: null };
	return { sql: database.db, env, backend: createImapBackend(env), owner, sam };
}

test("IMAP UIDs rise and stay put, and a filed message stays in its folder", async (t) => {
	const { sql, env, backend, owner } = await fixture(t);
	const first = await backend.open(owner, "INBOX");
	assert.equal(first.writable, true);
	assert.deepEqual(first.messages.map((row) => [row.id, row.uid]), [["inbox-1", 1]]);
	assert.equal(first.uidNext, 2);
	sql.exec(`INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, text_body, status, created_at)
		VALUES ('inbox-2', 'owner', 'm-support', 'inbound', 'bea@one.test', 'support@one.test', 'Later', 'two', 'received', 3)`);
	const second = await backend.open(owner, "INBOX");
	assert.deepEqual(second.messages.map((row) => [row.id, row.uid]), [["inbox-1", 1], ["inbox-2", 2]]);
	assert.equal(second.uidNext, 3);
	const again = await backend.open(owner, "INBOX");
	assert.equal(again.messages[0].uid, 1);

	const folder = await backend.open(owner, "Projects");
	assert.deepEqual(folder.messages.map((row) => row.id), ["filed"]);
	assert.equal((await backend.open(owner, "Sent")).messages.length, 0);
	await backend.expunge(owner, "Projects", ["filed"]);
	const row = sql.prepare("SELECT status, folder_id FROM messages WHERE id = 'filed'").get();
	assert.equal(row.status, "trash");
	assert.equal(row.folder_id, null);
	assert.equal((await backend.open(owner, "Trash")).messages[0].id, "filed");
	void env;
});

test("a read-only mailbox cannot change flags or send as an implicit domain", async (t) => {
	const { sql, env, backend, owner, sam } = await fixture(t);
	const opened = await backend.open(sam, "INBOX");
	assert.equal(opened.writable, false);
	assert.equal(opened.messages[0].writable, false);
	assert.equal(await backend.storeFlags(sam, "inbox-1", { seen: true, flagged: false }), false);
	assert.equal(sql.prepare("SELECT read FROM messages WHERE id = 'inbox-1'").get().read, 0);
	assert.deepEqual(await backend.expunge(sam, "INBOX", ["inbox-1"]), []);
	assert.equal(await backend.append(sam, "INBOX", Buffer.from("Subject: no\r\n\r\nno"), []), null);
	assert.equal(await mailboxIdForSender(env, sam, "support@two.test"), null);
	assert.equal(await mailboxIdForSender(env, owner, "support@two.test"), "m-support");
	assert.equal(await mailboxIdForSender(env, owner, "other@two.test"), null);
});

test("an appended message keeps its attachment where the webmail can download it", async (t) => {
	const { sql, backend, owner } = await fixture(t);
	const raw = Buffer.from(
		[
			"From: support@one.test",
			"To: ada@one.test",
			"Subject: File",
			"MIME-Version: 1.0",
			"Content-Type: multipart/mixed; boundary=bound",
			"",
			"--bound",
			"Content-Type: text/plain; charset=utf-8",
			"",
			"hello",
			"--bound",
			"Content-Type: text/plain; name=\"note.txt\"",
			"Content-Disposition: attachment; filename=\"note.txt\"",
			"",
			"note",
			"--bound--",
			"",
		].join("\r\n"),
	);
	const uid = await backend.append(owner, "INBOX", raw, []);
	assert.equal(uid, 1);
	const stored = sql.prepare("SELECT id FROM messages WHERE subject = 'File'").get();
	assert.ok(sql.prepare("SELECT count(*) AS count FROM message_attachments WHERE message_id = ?").get(stored.id).count >= 1);
	const opened = await backend.open(owner, "INBOX");
	assert.deepEqual(opened.messages.map((row) => row.uid), [1, 2]);
});
