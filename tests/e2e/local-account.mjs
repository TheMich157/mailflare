/**
 * Disposable account for Playwright. Writes straight into the development
 * server's SQLite file (MAILFLARE_TEST_STATE_PATH). This file is not imported
 * by the application and is not copied into the production image.
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");

export const e2eAccount = {
	email: "admin@example.com",
	password: "e2e-local-password",
};

function sqliteFiles(directory, found) {
	let names;
	try {
		names = readdirSync(directory);
	} catch {
		return;
	}
	for (const name of names) {
		const path = join(directory, name);
		let stat;
		try {
			stat = statSync(path);
		} catch {
			continue;
		}
		if (stat.isDirectory()) sqliteFiles(path, found);
		else if (name.endsWith(".sqlite")) found.push({ path, mtime: stat.mtimeMs });
	}
}

function openAccountDatabase() {
	const root = process.env.MAILFLARE_TEST_STATE_PATH;
	if (!root) throw new Error("MAILFLARE_TEST_STATE_PATH is not set; Playwright starts the server with it");
	const files = [];
	sqliteFiles(root, files);
	files.sort((left, right) => right.mtime - left.mtime);
	for (const file of files) {
		const db = new Database(file.path);
		const users = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
		if (users) return db;
		db.close();
	}
	throw new Error(`no migrated SQLite database under ${root}; POST /api/setup/prepare must run first`);
}

/** Replace the Playwright account, its mailbox, and one inbox message. */
export function ensureLocalAccount() {
	const db = openAccountDatabase();
	db.pragma("foreign_keys = ON");
	const now = Date.now();
	const passwordHash = bcrypt.hashSync(e2eAccount.password, 12);
	const reset = db.transaction(() => {
		db.prepare("UPDATE users SET deleted_at = ? WHERE email = ?").run(now, e2eAccount.email);
		db.prepare("DELETE FROM users WHERE email = ?").run(e2eAccount.email);
		db.prepare(
			`INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, remote_content_mode, created_at)
			 VALUES (?, ?, ?, 'E2E Admin', 'admin', 1, 'ask', ?)`,
		).run("e2e-user", e2eAccount.email, passwordHash, now);
		db.prepare(
			`INSERT INTO domains (id, user_id, hostname, zone_id, status, sending_provider, sending_requested, sending_enabled, routing_enabled, created_at)
			 VALUES ('e2e-domain', 'e2e-user', 'example.com', '00000000000000000000000000000000', 'active', 'none', 0, 0, 0, ?)`,
		).run(now);
		db.prepare(
			`INSERT INTO mailboxes (id, user_id, domain_id, local_part, display_name, type, use_all_domains, created_at)
			 VALUES ('e2e-mailbox', 'e2e-user', 'e2e-domain', 'admin', 'Admin', 'personal', 0, ?)`,
		).run(now);
		db.prepare(
			`INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, snippet, text_body, status, read, private_draft, created_at)
			 VALUES ('e2e-message', 'e2e-user', 'e2e-mailbox', 'inbound', 'notice@example.net', ?, 'E2E notice', 'A short notice for the undo test.', 'A short notice for the undo test.', 'received', 0, 0, ?)`,
		).run(e2eAccount.email, now);
	});
	try {
		reset();
	} finally {
		db.close();
	}
}
