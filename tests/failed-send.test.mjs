import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-failed-send-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: {
		send: join(root, "src/lib/email/send.ts"),
		sendability: join(root, "src/lib/email/sendability.ts"),
		errors: join(root, "src/app/api/send/error-utils.ts"),
		database: join(root, "server/runtime/sqlite-database.ts"),
		migrate: join(root, "server/runtime/migrate.ts"),
	},
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	external: ["better-sqlite3", "drizzle-orm", "drizzle-orm/*"],
	logLevel: "silent",
});

const load = (name) => import(pathToFileURL(join(outDir, `${name}.mjs`)).href);
const send = await load("send");
const sendability = await load("sendability");
const errors = await load("errors");
const { SqliteDatabase } = await load("database");
const { applyMigrations } = await load("migrate");
const seconds = (date) => Math.floor(date.getTime() / 1000);
const PROVIDER_ERROR = "Resend: The example.com domain is not verified";

function json(body, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function createFixture(t, { provider = "cloudflare", failSend = false } = {}) {
	const database = new SqliteDatabase(join(outDir, `${crypto.randomUUID()}.sqlite`));
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	const now = seconds(new Date());
	database.db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'kevin@example.com', 'Kevin', 'x', ?)").run(now);
	database.db.prepare("INSERT INTO domains (id, user_id, hostname, zone_id, sending_provider, created_at) VALUES ('d1', 'u1', 'example.com', 'zone', ?, ?)").run(provider, now);
	database.db.prepare("INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at) VALUES ('mb1', 'u1', 'd1', 'kevin', 'primary', ?)").run(now);
	const sent = [];
	const env = {
		DB: database,
		RESEND_API_KEY: provider === "resend" ? "re_test" : undefined,
		BUCKET: { put: async () => undefined, get: async () => null, delete: async () => undefined, head: async () => null },
		EMAIL: {
			send: async (message) => {
				sent.push(message);
				if (failSend) throw new Error(PROVIDER_ERROR);
				return { messageId: `<out-${sent.length}@example.com>` };
			},
		},
		OUTBOUND_QUEUE: { send: async () => undefined },
	};
	const input = { userId: "u1", mailboxId: "mb1", from: "kevin@example.com", to: "Anna <anna@example.org>", subject: "Hi", text: "hello" };
	const raw = database.db;
	const message = () => raw.prepare("SELECT id, status FROM messages").get();
	const job = () => raw.prepare("SELECT status, error FROM outbound_jobs").get();
	const count = (table) => raw.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
	return { env, sent, input, message, job, count };
}

test("an unverified Resend domain is refused before a message or job is stored", async (t) => {
	const { env, input, count } = await createFixture(t, { provider: "resend" });
	const original = globalThis.fetch;
	t.after(() => { globalThis.fetch = original; });
	globalThis.fetch = async (url) => {
		const path = String(url);
		if (path.endsWith("/domains")) return json({ data: [{ id: "dom_1", name: "example.com", status: "pending" }] });
		if (path.includes("/domains/dom_1")) return json({ id: "dom_1", name: "example.com", status: "pending", records: [] });
		throw new Error(`unexpected fetch ${path}`);
	};
	await assert.rejects(send.sendEmail(env, input), (error) => {
		assert.equal(error.message, PROVIDER_ERROR);
		return true;
	});
	assert.equal(count("messages"), 0);
	assert.equal(count("outbound_jobs"), 0);
	assert.equal(errors.getSendErrorStatus(PROVIDER_ERROR), 422);

	const now = Math.floor(Date.now() / 1000);
	const payload = JSON.stringify({ userId: "u1", from: "kevin@example.com", to: ["anna@example.org"], mailboxId: "mb1", subject: "Hi", text: "hello" });
	env.DB.db.prepare("INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, status, created_at) VALUES ('msg1', 'u1', 'mb1', 'outbound', 'kevin@example.com', 'anna@example.org', 'Hi', 'failed', ?)").run(now);
	env.DB.db.prepare("INSERT INTO outbound_jobs (id, user_id, message_id, status, payload, error, created_at, updated_at) VALUES ('job1', 'u1', 'msg1', 'failed', ?, 'old error', ?, ?)").run(payload, now, now);
	await assert.rejects(send.retryFailedSend(env, "msg1"), (error) => {
		assert.equal(error.message, PROVIDER_ERROR);
		return true;
	});
	assert.equal(env.DB.db.prepare("SELECT status FROM messages WHERE id = 'msg1'").get().status, "failed");
	assert.equal(env.DB.db.prepare("SELECT error FROM outbound_jobs WHERE id = 'job1'").get().error, PROVIDER_ERROR);
});

test("a provider rejection is stored, rethrown, and a retry can deliver it", async (t) => {
	const fixture = await createFixture(t, { failSend: true });
	await assert.rejects(send.sendEmail(fixture.env, fixture.input), (error) => {
		assert.equal(error.message, PROVIDER_ERROR);
		return true;
	});
	const failed = fixture.message();
	assert.equal(failed.status, "failed");
	assert.deepEqual(fixture.job(), { status: "failed", error: PROVIDER_ERROR });

	let sends = 0;
	fixture.env.EMAIL.send = async () => {
		sends += 1;
		assert.equal(fixture.job().status, "sending");
		const row = fixture.env.DB.db.prepare("SELECT id, message_id FROM outbound_jobs").get();
		await send.processOutboundQueue(fixture.env, {
			kind: "email.scheduled",
			jobId: row.id,
			messageId: row.message_id,
			scheduledAt: new Date().toISOString(),
		});
		return { messageId: "<retried@example.com>" };
	};
	await send.retryFailedSend(fixture.env, failed.id);
	assert.equal(sends, 1);
	assert.equal(fixture.message().status, "sent");
	assert.equal(fixture.job().status, "sent");
	assert.equal(fixture.job().error, null);
});

test("a verified domain is sent, and an unknown provider status does not block", () => {
	assert.equal(sendability.sendabilityError({ hostname: "example.com", provider: "resend", resendStatus: "verified", sesVerified: null }), null);
	assert.equal(sendability.sendabilityError({ hostname: "example.com", provider: "resend", resendStatus: null, sesVerified: null }), null);
	assert.equal(sendability.sendabilityError({ hostname: "example.com", provider: "resend", resendStatus: "pending", sesVerified: null }), PROVIDER_ERROR);
	assert.equal(sendability.sendabilityError({ hostname: "example.com", provider: "ses", resendStatus: null, sesVerified: false }), "Amazon SES: The example.com domain is not verified");
	assert.equal(sendability.sendabilityError({ hostname: "example.com", provider: "ses", resendStatus: null, sesVerified: null }), null);
	assert.equal(sendability.sendabilityError({ hostname: "example.com", provider: "cloudflare", resendStatus: null, sesVerified: null }), null);
	assert.equal(errors.getSendErrorStatus("Sending is not set up for example.com. Choose a sending provider on the Domains page."), 422);
});
