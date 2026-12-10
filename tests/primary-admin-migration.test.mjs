import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadApp } from "./helpers/real-db.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "drizzle/migrations");
const { app } = await loadApp("primary-admin", "");

test("two primary admins migrate to the earliest active one and the old columns stay", async (t) => {
	const dir = mkdtempSync(join(root, "node_modules", "mailflare-primary-migration-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	cpSync(source, dir, { recursive: true });
	rmSync(join(dir, "0104_one_primary_admin.sql"));
	const database = new app.SqliteDatabase(":memory:");
	t.after(() => database.db.close());
	await app.applyMigrations(database, dir);
	database.db.exec(`
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, disabled, created_at) VALUES
			('early-disabled', 'a@example.com', 'hash', 'A', 'admin', 1, 1, 1),
			('early-active', 'b@example.com', 'hash', 'B', 'admin', 1, 0, 10),
			('later', 'c@example.com', 'hash', 'C', 'admin', 1, 0, 20);
	`);
	cpSync(join(source, "0104_one_primary_admin.sql"), join(dir, "0104_one_primary_admin.sql"));
	assert.deepEqual(await app.applyMigrations(database, dir), ["0104_one_primary_admin.sql"]);
	assert.deepEqual(
		database.db.prepare("SELECT id FROM users WHERE is_primary_admin = 1").all(),
		[{ id: "early-active" }],
	);
	database.db.exec("INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('user', 'u@example.com', 'hash', 'U', 'user', 0, 30)");
	assert.equal(database.db.prepare("SELECT is_primary_admin FROM users WHERE id = 'user'").get().is_primary_admin, 0);
	assert.throws(() => database.db.exec("UPDATE users SET is_primary_admin = 1 WHERE id = 'later'"));
});
