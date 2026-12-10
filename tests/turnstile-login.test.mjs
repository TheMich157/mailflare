import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-turnstile-login-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const headersStub = join(directory, "next-headers-stub.mjs");
writeFileSync(headersStub, "export async function cookies() { return { get() { return undefined; } }; }\n");
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { hashPassword } from "./src/lib/auth/password.ts";
			export { POST as login } from "./src/app/api/auth/login/route.ts";
		`,
		resolveDir: root,
		sourcefile: "turnstile-login-entry.ts",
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
const { SqliteDatabase, applyMigrations, hashPassword, login } = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const saved = {
	NODE_ENV: process.env.NODE_ENV,
	RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT,
	RAILWAY_PROJECT_ID: process.env.RAILWAY_PROJECT_ID,
	NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
	TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
	nodeEnv: globalThis.__mailflareNodeEnv,
};

function restoreProcessEnv() {
	for (const key of ["NODE_ENV", "RAILWAY_ENVIRONMENT", "RAILWAY_PROJECT_ID", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"]) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	if (saved.nodeEnv === undefined) delete globalThis.__mailflareNodeEnv;
	else globalThis.__mailflareNodeEnv = saved.nodeEnv;
}

async function signIn(email, password, token) {
	return login(new Request("https://mailflare.test/api/auth/login", {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: "https://mailflare.test" },
		body: JSON.stringify({ email, password, ...(token ? { turnstileToken: token } : {}) }),
	}));
}

test("no Turnstile configured => login still works", async (t) => {
	const database = new SqliteDatabase(":memory:");
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	const password = "correct horse battery";
	database.db.prepare("INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('owner', 'owner@clipsyncloud.com', ?, 'Owner', 'admin', 1, 1)")
		.run(hashPassword(password));
	globalThis.__mailflareNodeEnv = { DB: database, MAILFLARE_RUNTIME: "node", LOGIN_RATE_LIMIT: { limit: async () => ({ success: true }) } };
	process.env.NODE_ENV = "production";
	process.env.RAILWAY_ENVIRONMENT = "production";
	process.env.RAILWAY_PROJECT_ID = "railway-project";
	delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
	delete process.env.TURNSTILE_SECRET_KEY;
	t.after(restoreProcessEnv);

	const response = await signIn("owner@clipsyncloud.com", password);
	assert.equal(response.status, 200, await response.clone().text());
	const body = await response.json();
	assert.equal(body.ok, true);
	assert.equal(body.userId, "owner");
	assert.match(response.headers.get("set-cookie") ?? "", /ep_session=/);

	process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "0x-site";
	const refused = await signIn("owner@clipsyncloud.com", password, "missing-secret");
	assert.equal(refused.status, 400);
	assert.equal((await refused.json()).code, "verification_failed");

	process.env.TURNSTILE_SECRET_KEY = "secret";
	t.mock.method(globalThis, "fetch", async (url) => {
		assert.equal(String(url), "https://challenges.cloudflare.com/turnstile/v0/siteverify");
		return Response.json({ success: false, "error-codes": ["invalid-input-response"] });
	});
	const misconfigured = await signIn("owner@clipsyncloud.com", password, "bad-token");
	assert.equal(misconfigured.status, 400);
	assert.equal((await misconfigured.json()).code, "verification_failed");

	t.mock.method(globalThis, "fetch", async () => Response.json({ success: true }));
	const verified = await signIn("owner@clipsyncloud.com", password, "good-token");
	assert.equal(verified.status, 200, await verified.clone().text());
});
