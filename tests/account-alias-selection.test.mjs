import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-account-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const headersStub = join(directory, "next-headers-stub.mjs");
writeFileSync(headersStub, "export async function cookies() { return { get() { return undefined; } }; }\n");
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { getDb } from "./src/db/index.ts";
			export { createSession } from "./src/lib/auth/session.ts";
			export { generateApiKey } from "./src/lib/api-keys.ts";
			export { createUserAccountSchema } from "./src/lib/validators.ts";
			export { GET as dashboardList, POST as dashboardCreate } from "./src/app/api/accounts/route.ts";
			export { POST as login } from "./src/app/api/auth/login/route.ts";
			export { POST as apiCreate } from "./src/app/api/v1/accounts/route.ts";
			export { registerAdminMcpTools } from "./src/lib/mcp/admin-tools.ts";
			export { getMailboxDomainAddresses } from "./src/lib/mailboxes/domain-addresses.ts";
			export { resolveInboundAddress } from "./src/lib/email/routing.ts";
			export { getAuthorizedSenderAddress } from "./src/lib/email/sender.ts";
		`,
		resolveDir: root,
		sourcefile: "account-alias-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	alias: { "next/headers": headersStub, "next/server": "next/server.js", "cloudflare:workers": "./server/runtime/cloudflare-workers.ts" },
	logLevel: "silent",
});
const {
	SqliteDatabase, applyMigrations, getDb, createSession, generateApiKey, createUserAccountSchema,
	dashboardCreate, dashboardList, apiCreate, login, registerAdminMcpTools, getMailboxDomainAddresses, resolveInboundAddress, getAuthorizedSenderAddress,
} = await import(pathToFileURL(join(directory, "entry.mjs")).href);
const key = await generateApiKey();

async function fixture(t, { rules = [], failAddress, slowAddress } = {}) {
	const database = new SqliteDatabase(":memory:");
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	database.db.exec(`
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES
			('admin', 'owner@one.test', 'hash', 'Owner', 'admin', 1, 1),
			('other', 'owner@foreign.test', 'hash', 'Other', 'admin', 0, 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES
			('one', 'admin', 'staff.one.test', 'zone-one', 'active', 1),
			('two', 'admin', 'sales.two.test', 'zone-two', 'active', 1),
			('pending', 'admin', 'pending.staff.one.test', 'zone-pending', 'pending', 1),
			('apex', 'admin', 'one.test', 'zone-apex', 'active', 1),
			('foreign', 'other', 'foreign.test', 'zone-foreign', 'active', 1);
		INSERT INTO license_settings (id, instance_id, plan, state, features, updated_at)
			VALUES ('default', 'test-instance', 'team', 'active', '[]', 1);
	`);
	database.db.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, key_sha256, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
		.run("key", "admin", "Test", key.prefix, key.hash, key.sha256, '["accounts"]', 1);
	const env = { DB: database, CF_TOKEN: "test-only", MAILFLARE_RUNTIME: "node", LOGIN_RATE_LIMIT: { limit: async () => ({ success: true }) } };
	globalThis.__mailflareNodeEnv = env;
	t.after(() => { delete globalThis.__mailflareNodeEnv; });
	const session = await createSession(env, "admin");
	const currentRules = structuredClone(rules);
	const calls = [];
	let nextRule = 0;
	t.mock.method(globalThis, "fetch", async (url, init = {}) => {
		const parsed = new URL(url);
		assert.equal(parsed.origin, "https://api.cloudflare.com", "tests must never contact a real service");
		const match = parsed.pathname.match(/^\/client\/v4\/zones\/([^/]+)\/email\/routing\/rules(?:\/([^/]+))?$/);
		assert.ok(match, parsed.pathname);
		const [, zoneId, ruleId] = match;
		const method = init.method ?? "GET";
		const body = init.body ? JSON.parse(init.body) : null;
		calls.push({ method, zoneId, ruleId, body });
		if (method === "GET") return Response.json({ success: true, result: structuredClone(currentRules.filter((rule) => rule.zoneId === zoneId)) });
		const address = body?.matchers?.[0]?.value;
		if (slowAddress && address === slowAddress) await new Promise((resolve) => setTimeout(resolve, 20));
		if (failAddress && address === failAddress) return Response.json({ success: false, errors: [{ message: "Simulated routing failure" }] }, { status: 502 });
		if (method === "POST") {
			const rule = { ...body, id: `new-${++nextRule}`, zoneId };
			currentRules.push(rule);
			return Response.json({ success: true, result: rule });
		}
		const index = currentRules.findIndex((rule) => rule.id === ruleId && rule.zoneId === zoneId);
		assert.notEqual(index, -1);
		if (method === "DELETE") currentRules.splice(index, 1);
		if (method === "PUT") currentRules[index] = { ...body, id: ruleId, zoneId };
		return Response.json({ success: true, result: currentRules[index] ?? null });
	});
	const post = (kind, overrides = {}, token) => {
		const handler = kind === "dashboard" ? dashboardCreate : apiCreate;
		const credential = token ?? (kind === "dashboard" ? session : key.fullKey);
		const headers = kind === "dashboard"
			? { Cookie: `ep_session=${encodeURIComponent(credential)}`, Origin: "https://mailflare.test", "Content-Type": "application/json" }
			: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" };
		return handler(new Request(`https://mailflare.test/api/${kind === "dashboard" ? "" : "v1/"}accounts`, {
			method: "POST",
			headers,
			body: JSON.stringify({ username: "sam", domainId: "one", password: "test-password", ...overrides }),
		}));
	};
	const mailbox = () => {
		const row = database.db.prepare("SELECT * FROM mailboxes WHERE local_part = 'sam'").get();
		return row && { id: row.id, userId: row.user_id, domainId: row.domain_id, localPart: row.local_part, useAllDomains: !!row.use_all_domains };
	};
	const list = () => dashboardList(new Request("https://mailflare.test/api/accounts", {
		headers: { Cookie: `ep_session=${encodeURIComponent(session)}` },
	}));
	const signIn = (email, password = "test-password") => login(new Request("https://mailflare.test/api/auth/login", {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: "https://mailflare.test" },
		body: JSON.stringify({ email, password }),
	}));
	return { database, env, db: getDb(env), post, mailbox, list, signIn, calls, currentRules };
}

for (const kind of ["dashboard", "api"]) {
	test(`${kind}: primary-only creation does not grant addresses on other domains`, async (t) => {
		const f = await fixture(t);
		assert.equal((await f.post(kind, { useAllDomains: false })).status, 201);
		const mailbox = f.mailbox();
		assert.ok(f.database.db.prepare("SELECT booking_username FROM users WHERE id = ?").get(mailbox.userId).booking_username);
		assert.equal(mailbox.useAllDomains, false);
		assert.deepEqual(await getMailboxDomainAddresses(f.db, mailbox), ["sam@staff.one.test"]);
		assert.equal((await resolveInboundAddress(f.db, "sam@staff.one.test")).mailbox.mailboxId, mailbox.id);
		assert.equal(await resolveInboundAddress(f.db, "sam@sales.two.test"), null);
		await assert.rejects(getAuthorizedSenderAddress(f.env, { userId: mailbox.userId, mailboxId: mailbox.id, from: "sam@sales.two.test" }), /Sender address/);
		assert.deepEqual(f.calls.filter((call) => call.method === "POST").map((call) => call.body.matchers[0].value), ["sam@staff.one.test"]);
	});

	test(`${kind}: explicit aliases receive and send through the same mailbox`, async (t) => {
		const f = await fixture(t);
		const response = await f.post(kind, { useAllDomains: false, aliases: [{ domainId: "two", localPart: " Sales " }, { domainId: "one", localPart: "support" }] });
		assert.equal(response.status, 201);
		const body = await response.json();
		assert.equal(body.account.email, "sam@staff.one.test");
		assert.equal("passwordHash" in body.account, false);
		const mailbox = f.mailbox();
		assert.deepEqual((await getMailboxDomainAddresses(f.db, mailbox)).sort(), ["sales@sales.two.test", "sam@staff.one.test", "support@staff.one.test"]);
		assert.equal((await resolveInboundAddress(f.db, "sales@sales.two.test")).mailbox.mailboxId, mailbox.id);
		assert.equal((await getAuthorizedSenderAddress(f.env, { userId: mailbox.userId, mailboxId: mailbox.id, from: "sales@sales.two.test" })).mailboxId, mailbox.id);
		assert.equal(await resolveInboundAddress(f.db, "sam@sales.two.test"), null);
		f.database.db.exec("INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES ('later', 'admin', 'later.test', 'manual', 'active', 1)");
		assert.equal(await resolveInboundAddress(f.db, "sam@later.test"), null);
		assert.equal((await getMailboxDomainAddresses(f.db, mailbox)).includes("sam@later.test"), false);
	});
}

test("omitted useAllDomains stays scoped, and only an apex admin can opt in", async (t) => {
	const f = await fixture(t);
	assert.equal((await f.post("api")).status, 201);
	assert.equal(f.mailbox().useAllDomains, false);
	assert.deepEqual(await getMailboxDomainAddresses(f.db, f.mailbox()), ["sam@staff.one.test"]);
	f.database.db.exec("INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES ('later', 'admin', 'later.staff.test', 'manual', 'active', 1)");
	assert.equal(await resolveInboundAddress(f.db, "sam@later.staff.test"), null);
	assert.equal((await f.post("api", { username: "pat", domainId: "apex" })).status, 403);
	assert.equal((await f.post("api", { username: "lea", aliases: [{ domainId: "apex", localPart: "lea" }] })).status, 403);
	const holder = await f.post("dashboard", { username: "ada", domainId: "apex", role: "admin", useAllDomains: true });
	assert.equal(holder.status, 201, await holder.clone().text());
	const ada = f.database.db.prepare("SELECT use_all_domains AS useAllDomains FROM mailboxes WHERE local_part = 'ada'").get();
	assert.equal(!!ada.useAllDomains, true);
	f.database.db.exec("INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES ('later-apex', 'admin', 'later.test', 'manual', 'active', 1)");
	assert.equal((await resolveInboundAddress(f.db, "ada@later.test")).mailbox.localPart, "ada");
	const scoped = await f.post("dashboard", { username: "jane", useAllDomains: true, aliases: [{ domainId: "two", localPart: "billing" }] });
	assert.equal(scoped.status, 201);
	assert.equal(!!f.database.db.prepare("SELECT use_all_domains AS useAllDomains FROM mailboxes WHERE local_part = 'jane'").get().useAllDomains, false);
	const address = await resolveInboundAddress(f.db, "billing@sales.two.test");
	assert.equal(address.mailbox.localPart, "jane");
});

test("admin MCP forwards alias selection to the same account creation handler", async (t) => {
	const f = await fixture(t);
	const handlers = new Map();
	registerAdminMcpTools({ registerTool: (name, _schema, handler) => handlers.set(name, handler) }, { scopes: ["accounts"] }, "https://mailflare.test", `Bearer ${key.fullKey}`);
	const result = await handlers.get("manage_accounts")({ action: "create", data: { username: "sam", domainId: "one", password: "test-password", useAllDomains: false, aliases: [{ domainId: "two", localPart: "sales" }] } });
	assert.equal(result.isError, false);
	assert.equal(JSON.parse(result.content[0].text).status, 201);
	assert.deepEqual((await getMailboxDomainAddresses(f.db, f.mailbox())).sort(), ["sales@sales.two.test", "sam@staff.one.test"]);
});

test("invalid, duplicate, foreign, and inactive aliases fail before provisioning", async (t) => {
	const f = await fixture(t);
	for (const aliases of [
		[{ domainId: "one", localPart: "s.a.m+tag" }],
		[{ domainId: "two", localPart: "sales" }, { domainId: "two", localPart: "SALES" }],
		[{ domainId: "foreign", localPart: "sales" }],
		[{ domainId: "pending", localPart: "sales" }],
		[{ domainId: "missing", localPart: "sales" }],
		[{ domainId: "two", localPart: "not an address" }],
		[{ domainId: "two", localPart: "+tag" }],
	]) {
		assert.equal((await f.post("api", { useAllDomains: false, aliases })).status, 400, JSON.stringify(aliases));
	}
	assert.equal(f.calls.length, 0);
	assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM users").get().count, 2);
	assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM mailbox_aliases").get().count, 0);
});

test("mailbox and alias conflicts include normalized primary addresses", async (t) => {
	const f = await fixture(t);
	f.database.db.exec(`
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES ('existing', 'admin', 'two', 'sales', 1);
		INSERT INTO mailbox_aliases (id, mailbox_id, domain_id, local_part, created_at) VALUES ('alias', 'existing', 'one', 'support', 1);
	`);
	for (const input of [
		{ aliases: [{ domainId: "two", localPart: "s.a.l.e.s+tag" }] },
		{ aliases: [{ domainId: "one", localPart: "SUPPORT" }] },
		{ username: "support" },
		{ username: "s.u.p.p.o.r.t+tag" },
	]) assert.equal((await f.post("dashboard", { useAllDomains: false, ...input })).status, 409);
	assert.equal(f.calls.length, 0);
	assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM users").get().count, 2);
});

test("explicit addresses take precedence over implicit all-domain aliases", async (t) => {
	const f = await fixture(t);
	f.database.db.exec("INSERT INTO mailboxes (id, user_id, domain_id, local_part, use_all_domains, created_at) VALUES ('existing', 'admin', 'one', 'sales', 1, 1)");
	assert.equal((await f.post("api", { useAllDomains: false, aliases: [{ domainId: "two", localPart: "sales" }] })).status, 201);
	assert.equal((await resolveInboundAddress(f.db, "sales@sales.two.test")).mailbox.mailboxId, f.mailbox().id);
	assert.equal((await resolveInboundAddress(f.db, "sales@staff.one.test")).mailbox.mailboxId, "existing");
});

test("database failures leave no partial account, aliases, or routing rules", async (t) => {
	const f = await fixture(t);
	f.database.db.exec("CREATE TRIGGER fail_alias BEFORE INSERT ON mailbox_aliases WHEN NEW.local_part = 'alias40' BEGIN SELECT RAISE(ABORT, 'Simulated insert failure'); END");
	const aliases = Array.from({ length: 41 }, (_, i) => ({ domainId: "two", localPart: `alias${i}` }));
	assert.equal((await f.post("api", { useAllDomains: false, aliases })).status, 502);
	assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM users").get().count, 2);
	assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM mailboxes").get().count, 0);
	assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM mailbox_aliases").get().count, 0);
	assert.equal(f.calls.length, 0);
});

function workerRule(id, address, enabled) {
	return { id, zoneId: "zone-one", enabled, name: "Existing route", priority: 20, actions: [{ type: "worker", value: ["mailflare"] }], matchers: [{ type: "literal", field: "to", value: address }] };
}

for (const enabled of [true, false]) {
	test(`routing failure cleans up completed requests and preserves a previously ${enabled ? "enabled" : "disabled"} rule`, async (t) => {
		const original = workerRule("old", "sam@staff.one.test", enabled);
		const f = await fixture(t, { rules: [original], failAddress: "broken@sales.two.test", slowAddress: "slow@sales.two.test" });
		const response = await f.post("api", { useAllDomains: false, aliases: [{ domainId: "two", localPart: "slow" }, { domainId: "two", localPart: "broken" }] });
		assert.equal(response.status, 502);
		assert.deepEqual(f.currentRules, [original]);
		assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM users").get().count, 2);
		assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM mailboxes").get().count, 0);
		assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM mailbox_aliases").get().count, 0);
		assert.ok(f.calls.some((call) => call.method === "DELETE"), "a successfully provisioned alias must be rolled back");
	});
}

test("account creation still enforces admin authorization without a license", async (t) => {
	const f = await fixture(t);
	assert.equal((await f.post("api", {}, "invalid-test-key")).status, 401);
	assert.equal((await f.post("dashboard", {}, "invalid-test-session")).status, 403);
	f.database.db.exec("UPDATE license_settings SET plan = 'community', state = 'inactive', seat_limit = 1");
	assert.equal((await f.post("api", { username: "open-api" })).status, 201);
	assert.equal((await f.post("dashboard", { username: "open-dash" })).status, 201);
	assert.ok(f.calls.some((call) => call.method === "POST"));
});

test("an admin can create unlimited accounts with email and password, and those accounts can sign in", async (t) => {
	const f = await fixture(t);
	f.database.db.exec("UPDATE license_settings SET plan = 'community', state = 'inactive', seat_limit = 1");
	const password = "test-password";
	for (const username of ["ada", "bea", "cy"]) {
		const created = await f.post("dashboard", { username, password });
		assert.equal(created.status, 201, username);
		assert.equal((await created.json()).account.email, `${username}@staff.one.test`);
		const signedIn = await f.signIn(`${username}@staff.one.test`, password);
		assert.equal(signedIn.status, 200, username);
		const body = await signedIn.json();
		assert.equal(body.ok, true);
		assert.equal(body.token, undefined);
		assert.match(signedIn.headers.get("set-cookie") ?? "", /ep_session=/);
	}
	const listed = await f.list();
	assert.equal(listed.status, 200);
	const payload = await listed.json();
	assert.equal(payload.seats.limit, null);
	assert.ok(payload.seats.used >= 5);
	assert.equal(f.calls.every((call) => call.zoneId), true);
});

for (const separateDomains of [false, true]) {
	test(`more than 50 aliases on ${separateDomains ? "separate domains" : "one domain"} stay within database parameter limits`, async (t) => {
		const f = await fixture(t);
		f.database.db.exec("UPDATE domains SET zone_id = 'manual'");
		const aliases = Array.from({ length: 125 }, (_, i) => ({ domainId: separateDomains ? `domain${i}` : "two", localPart: `alias${i}` }));
		if (separateDomains) {
			const insert = f.database.db.prepare("INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES (?, 'admin', ?, 'manual', 'active', 1)");
			for (const alias of aliases) insert.run(alias.domainId, `${alias.domainId}.staff.test`);
		}
		const prepare = f.database.prepare.bind(f.database);
		t.mock.method(f.database, "prepare", (query) => {
			const statement = prepare(query);
			const bind = statement.bind.bind(statement);
			statement.bind = (...values) => {
				assert.ok(values.length <= 100, "each statement must fit D1's 100-parameter limit");
				return bind(...values);
			};
			return statement;
		});
		assert.equal((await f.post("api", { useAllDomains: false, aliases })).status, 201);
		assert.equal(f.database.db.prepare("SELECT count(*) AS count FROM mailbox_aliases").get().count, 125);
		assert.equal((await getMailboxDomainAddresses(f.db, f.mailbox())).length, 126);
		assert.equal(f.calls.length, 0);
	});
}

test("the all-domain boolean rejects truthy strings", () => {
	const input = { username: "sam", domainId: "one", password: "test-password" };
	assert.equal(createUserAccountSchema.safeParse({ ...input, useAllDomains: "false" }).success, false);
});

for (const kind of ["dashboard", "api"]) {
	test(`${kind}: mailbox manager may create accounts on the creator's domains`, async (t) => {
		const f = await fixture(t);
		f.database.db.exec(`
			INSERT INTO users (id, email, password_hash, name, role, can_manage_mailboxes, can_manage_domains, can_manage_users, created_by_user_id, created_at)
			VALUES ('manager', 'manager@one.test', 'hash', 'Manager', 'admin', 1, 1, 1, 'admin', 1)
		`);
		const managerKey = await generateApiKey();
		f.database.db.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, key_sha256, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
			.run("manager-key", "manager", "Manager", managerKey.prefix, managerKey.hash, managerKey.sha256, '["accounts"]', 1);
		const managerSession = await createSession(f.env, "manager");
		const token = kind === "dashboard" ? managerSession : managerKey.fullKey;
		const created = await f.post(kind, { useAllDomains: false }, token);
		assert.equal(created.status, 201, await created.clone().text());
		assert.equal(f.mailbox().domainId, "one");
		assert.equal((await f.post(kind, { username: "foreign", domainId: "foreign", useAllDomains: false }, token)).status, 404);
		assert.equal((await f.post(kind, { username: "solo", domainId: "two", useAllDomains: false }, token)).status, 201);
	});
}

test("the database accepts only one primary admin", async (t) => {
	const f = await fixture(t);
	assert.throws(() => f.database.db.exec("INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('second', 'second@staff.one.test', 'hash', 'Second', 'admin', 1, 1)"));
	f.database.db.exec("UPDATE users SET is_primary_admin = 0 WHERE id = 'admin'");
	f.database.db.exec("INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('second', 'second@staff.one.test', 'hash', 'Second', 'admin', 1, 1)");
	assert.throws(() => f.database.db.exec("UPDATE users SET is_primary_admin = 1 WHERE id = 'admin'"));
});
