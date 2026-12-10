import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("auth-hardening", `
	export { GET as setupStatus } from "./src/app/api/setup/status/route.ts";
	export { listCompanyDirectory, updateDirectoryMeta } from "./src/lib/company/directory.ts";
	export { isSeedAllowed, isLoopbackAddress } from "./src/lib/seed-access.ts";
	export { turnstileRequired, verifyTurnstileToken, warnTurnstileConfiguration } from "./src/lib/auth/turnstile.ts";
	export { resolveProxiedClientIp, trustReverseProxy, trustedProxyHops, clientIpFromForwarded } from "./src/lib/http/forwarded.ts";
	export { POST as mintKey } from "./src/app/api/accounts/[id]/flectar-key/route.ts";
	export { createSession } from "./src/lib/auth/session.ts";
	export { createStepUpGrant } from "./src/lib/auth/webauthn/grants.ts";
`);

test("demo seeding needs an explicit localhost opt-in and stays shut on any deploy", () => {
	const local = { MAILFLARE_ALLOW_SEED: "1", NODE_ENV: "development", APP_URL: "http://localhost:3000" };
	const localRequest = new Request("http://localhost:3000/api/seed", { method: "POST" });
	assert.equal(app.isSeedAllowed(local), true);
	assert.equal(app.isSeedAllowed(local, localRequest), true);
	assert.equal(app.isSeedAllowed({ ...local, NODE_ENV: "test", APP_URL: "http://127.0.0.1:3000" }), true);
	assert.equal(app.isSeedAllowed({ ...local, APP_URL: "http://[::1]:3000" }), true);
	assert.equal(app.isSeedAllowed({ ...local, NODE_ENV: "test", APP_URL: undefined }), false);
	assert.equal(app.isSeedAllowed({ NODE_ENV: "development" }), false);
	assert.equal(app.isSeedAllowed({ NODE_ENV: "test" }), false);
	assert.equal(app.isSeedAllowed({ ...local, NODE_ENV: "production" }), false);
	assert.equal(app.isSeedAllowed({ ...local, NODE_ENV: undefined }), false);
	assert.equal(app.isSeedAllowed({ ...local, MAILFLARE_ALLOW_SEED: undefined }), false);
	assert.equal(app.isSeedAllowed({}), false);
	assert.equal(app.isSeedAllowed({ ...local, RAILWAY_ENVIRONMENT: "production" }), false);
	assert.equal(app.isSeedAllowed({ ...local, NODE_ENV: "test", RAILWAY_PROJECT_ID: "proj" }), false);
	assert.equal(app.isSeedAllowed({ ...local, NODE_ENV: "development", RAILWAY_SERVICE_ID: "svc" }), false);
	assert.equal(app.isSeedAllowed({ ...local, APP_URL: "https://mail.clipsyncloud.com" }), false);
	assert.equal(app.isSeedAllowed({ ...local, APP_URL: "not a url" }), false);
	assert.equal(app.isSeedAllowed({ ...local, APP_URL: "http://localhost.evil.example" }), false);
	assert.equal(app.isSeedAllowed(local, new Request("https://mail.clipsyncloud.com/api/seed", { method: "POST" })), false);
	const node = { ...local, MAILFLARE_RUNTIME: "node" };
	const seeded = (peer, url = "http://localhost:3000/api/seed") => app.isSeedAllowed(node, new Request(url, {
		method: "POST",
		headers: peer ? { "x-mailflare-peer-ip": peer } : {},
	}));
	assert.equal(seeded("127.0.0.1"), true);
	assert.equal(seeded("::1"), true);
	assert.equal(seeded("::ffff:127.0.0.1"), true);
	assert.equal(seeded("127.0.0.2"), true);
	assert.equal(seeded("203.0.113.5"), false);
	assert.equal(seeded("::ffff:203.0.113.5"), false);
	assert.equal(seeded(undefined), false);
	assert.equal(seeded("127.0.0.1", "https://mail.clipsyncloud.com/api/seed"), false);
	assert.equal(app.isLoopbackAddress("localhost"), false);
});

test("Turnstile stays off when neither key is set, and fails closed only for a site key without a secret", async () => {
	const request = new Request("https://mailflare.test/api/auth/login", { method: "POST" });
	const open = {
		NODE_ENV: "production",
		RAILWAY_ENVIRONMENT_NAME: "production",
		NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
		TURNSTILE_SECRET_KEY: "",
	};
	assert.equal(app.turnstileRequired(open), false);
	assert.equal(await app.verifyTurnstileToken(open, request, undefined), true);
	const secretOnly = { ...open, TURNSTILE_SECRET_KEY: "secret" };
	assert.equal(app.turnstileRequired(secretOnly), false);
	assert.equal(await app.verifyTurnstileToken(secretOnly, request, undefined), true);
	const siteOnly = { ...open, NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x-site" };
	assert.equal(app.turnstileRequired(siteOnly), true);
	assert.equal(await app.verifyTurnstileToken(siteOnly, request, "token"), false);
	const warnings = [];
	const errors = [];
	const originalWarn = console.warn;
	const originalError = console.error;
	console.warn = (...args) => warnings.push(args.join(" "));
	console.error = (...args) => errors.push(args.join(" "));
	try {
		app.warnTurnstileConfiguration(open);
		app.warnTurnstileConfiguration(siteOnly);
	} finally {
		console.warn = originalWarn;
		console.error = originalError;
	}
	assert.match(warnings.join("\n"), /Turnstile is disabled/);
	assert.match(errors.join("\n"), /TURNSTILE_SECRET_KEY is missing/);
});

test("Railway's proxy is trusted unless TRUST_PROXY explicitly turns it off", () => {
	const previous = {
		TRUST_PROXY: process.env.TRUST_PROXY,
		RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT,
		RAILWAY_ENVIRONMENT_NAME: process.env.RAILWAY_ENVIRONMENT_NAME,
		RAILWAY_PROJECT_ID: process.env.RAILWAY_PROJECT_ID,
		RAILWAY_SERVICE_ID: process.env.RAILWAY_SERVICE_ID,
	};
	try {
		delete process.env.TRUST_PROXY;
		delete process.env.RAILWAY_ENVIRONMENT;
		delete process.env.RAILWAY_ENVIRONMENT_NAME;
		delete process.env.RAILWAY_PROJECT_ID;
		delete process.env.RAILWAY_SERVICE_ID;
		assert.equal(app.trustReverseProxy(undefined), false);
		assert.equal(app.trustedProxyHops(undefined), 0);
		process.env.RAILWAY_ENVIRONMENT = "production";
		assert.equal(app.trustReverseProxy(undefined), true);
		assert.equal(app.trustedProxyHops(undefined), 2, "Railway's edge is two hops from the app");
		assert.equal(app.trustReverseProxy("0"), false);
		assert.equal(app.trustedProxyHops("0"), 0);
		assert.equal(app.trustReverseProxy("false"), false);
		delete process.env.RAILWAY_ENVIRONMENT;
		assert.equal(app.trustReverseProxy("1"), true);
		assert.equal(app.trustedProxyHops("1"), 1);
		assert.equal(app.trustedProxyHops("2"), 2);
		const spoofed = {
			trustProxy: true,
			forwardedFor: "9.9.9.9, 203.0.113.8",
			realIp: "198.51.100.4",
			socketAddress: "10.0.0.1",
		};
		assert.equal(app.resolveProxiedClientIp(spoofed), "203.0.113.8");
		assert.equal(app.resolveProxiedClientIp({ ...spoofed, trustProxy: false }), "10.0.0.1");
		assert.equal(app.resolveProxiedClientIp({ ...spoofed, forwardedFor: undefined }), "198.51.100.4");
		assert.equal(app.resolveProxiedClientIp({ trustProxy: true, socketAddress: "10.0.0.1" }), "10.0.0.1");
		assert.equal(app.clientIpFromForwarded({
			forwardedFor: "203.0.113.5, 100.64.0.8",
			socketAddress: "100.64.0.2",
			trustedHops: 2,
		}), "203.0.113.5");
	} finally {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});

test("setup status hides the primary domain once an admin exists", async (t) => {
	const fixture = await newDatabase(t, `
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at)
			VALUES ('owner', 'owner@clipsyncloud.com', 'hash', 'Owner', 'user', 0, 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at)
			VALUES ('one', 'owner', 'clipsyncloud.com', 'zone', 'active', 1);
	`);
	globalThis.__mailflareNodeEnv = fixture.env;
	t.after(() => { delete globalThis.__mailflareNodeEnv; });
	const before = await (await app.setupStatus(new Request("http://localhost/api/setup/status"))).json();
	assert.equal(before.ready, false);
	assert.equal(before.primaryDomain.hostname, "clipsyncloud.com");
	fixture.sqlite.prepare("INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('admin', 'admin@clipsyncloud.com', 'hash', 'Admin', 'admin', 1, 1)").run();
	const after = await (await app.setupStatus(new Request("http://localhost/api/setup/status"))).json();
	assert.deepEqual(after, { ready: true });
});

test("the company directory keeps Discord ids for managers", async (t) => {
	const fixture = await newDatabase(t, `
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at)
			VALUES ('admin', 'admin@clipsyncloud.com', 'hash', 'Admin', 'admin', 1, 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at)
			VALUES ('one', 'admin', 'clipsyncloud.com', 'zone', 'active', 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at)
			VALUES ('mb', 'admin', 'one', 'admin', 'personal', 1);
	`);
	await app.updateDirectoryMeta(fixture.env, "user:admin", { discordUserId: "123456789012345678", discordUsername: "admin" });
	const staff = await app.listCompanyDirectory(fixture.env, "", { includeDiscordIds: false });
	const managers = await app.listCompanyDirectory(fixture.env, "", { includeDiscordIds: true });
	assert.equal(staff.find((entry) => entry.id === "user:admin").discordUserId, "");
	assert.equal(staff.find((entry) => entry.id === "user:admin").role, "primary_admin");
	assert.equal(managers.find((entry) => entry.id === "user:admin").discordUserId, "123456789012345678");
});

test("minting a Flectar key needs a step-up grant for that account and is audited", async (t) => {
	const fixture = await newDatabase(t, `
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, can_manage_users, created_at) VALUES
			('admin', 'admin@clipsyncloud.com', 'hash', 'Admin', 'admin', 1, 1, 1),
			('member', 'member@hr.clipsyncloud.com', 'hash', 'Member', 'user', 0, 0, 1),
			('other', 'other@clipsyncloud.com', 'hash', 'Other', 'admin', 0, 0, 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at)
			VALUES ('one', 'admin', 'clipsyncloud.com', 'zone', 'active', 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at)
			VALUES ('mb', 'member', 'one', 'member', 'personal', 1);
	`);
	globalThis.__mailflareNodeEnv = fixture.env;
	t.after(() => { delete globalThis.__mailflareNodeEnv; });
	const token = await app.createSession(fixture.env, "admin");
	const mint = (id, body) => app.mintKey(new Request(`https://mail.test/api/accounts/${id}/flectar-key`, {
		method: "POST",
		headers: { cookie: `ep_session=${token}`, origin: "https://mail.test", "content-type": "application/json" },
		body: JSON.stringify(body ?? {}),
	}), { params: Promise.resolve({ id }) });
	assert.equal((await mint("member")).status, 401);
	assert.equal((await mint("other", { stepUpToken: "0123456789abcdef" })).status, 403);
	const grant = await app.createStepUpGrant(fixture.env, {
		userId: "admin",
		sessionToken: token,
		action: "admin.app_password",
		targetUserId: "member",
		expectedActorSecurityVersion: 0,
	});
	const created = await mint("member", { stepUpToken: grant });
	assert.equal(created.status, 201, await created.clone().text());
	const body = await created.json();
	assert.equal(typeof body.jmap.appPassword, "string");
	assert.equal(body.jmap.appPassword.length > 0, true);
	const audit = fixture.sqlite.prepare("SELECT action, target_user_id FROM audit_logs").get();
	assert.deepEqual(audit, { action: "auth.app_password_created", target_user_id: "member" });
	assert.equal((await mint("member", { stepUpToken: grant })).status, 401);
});
