import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-mail-client-auth-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export { allowMailClientAuth, mailClientAuthKey, resetMailClientAuthWindow, spendMailClientAuthGlobal } from "./src/lib/mail/client-auth-limit.ts";
			export { authenticateMailClient } from "./src/lib/mail/client-backend.ts";
			export { imapGuessKey, noteImapFailure, noteImapSuccess, resetImapGuesses, tooManyImapGuesses } from "./server/runtime/imap-session.ts";
		`,
		resolveDir: root,
		sourcefile: "mail-client-auth-entry.ts",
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

const { allowMailClientAuth, mailClientAuthKey, resetMailClientAuthWindow, spendMailClientAuthGlobal, authenticateMailClient, imapGuessKey, noteImapFailure, noteImapSuccess, resetImapGuesses, tooManyImapGuesses } = await import(
	pathToFileURL(join(outDir, "entry.mjs")).href
);

function limiter(max) {
	const counts = new Map();
	const keys = [];
	return {
		keys,
		async limit({ key }) {
			keys.push(key);
			const next = (counts.get(key) ?? 0) + 1;
			counts.set(key, next);
			return { success: next <= max };
		},
	};
}

test("a shared relay address does not put every account in one bucket", async () => {
	resetMailClientAuthWindow();
	const budgets = limiter(1);
	const env = { LOGIN_RATE_LIMIT: budgets };
	assert.equal(await allowMailClientAuth(env, "Ada@clipsyncloud.com"), true);
	assert.equal(await allowMailClientAuth(env, "ada@clipsyncloud.com"), false);
	assert.equal(await allowMailClientAuth(env, "bea@clipsyncloud.com"), true);
	assert.deepEqual(budgets.keys, [
		"mail-auth:ada@clipsyncloud.com",
		"mail-auth:ada@clipsyncloud.com",
		"mail-auth:bea@clipsyncloud.com",
	]);
	assert.equal(budgets.keys.some((key) => key.includes("10.")), false);
	assert.equal(mailClientAuthKey(" Ada@clipsyncloud.com "), "mail-auth:ada@clipsyncloud.com");
});

test("mail client auth fails closed without a limiter, on a blank name, and when the limiter throws", async () => {
	resetMailClientAuthWindow();
	assert.equal(await allowMailClientAuth({}, "ada@clipsyncloud.com"), false);
	assert.equal(await allowMailClientAuth({ LOGIN_RATE_LIMIT: limiter(5) }, "  "), false);
	assert.equal(await allowMailClientAuth({ LOGIN_RATE_LIMIT: { limit: async () => { throw new Error("down"); } } }, "ada@clipsyncloud.com"), false);
	assert.equal(await authenticateMailClient({}, "submission", "ada@clipsyncloud.com", "secret", "10.0.0.8"), null);
	assert.equal(await authenticateMailClient({ LOGIN_RATE_LIMIT: { limit: async () => { throw new Error("down"); } } }, "imap", "ada@clipsyncloud.com", "secret", "10.0.0.8"), null);
});

test("thirty IMAP failures lock that account only", () => {
	resetImapGuesses();
	const now = 1_000;
	for (let attempt = 0; attempt < 30; attempt += 1) noteImapFailure("Ada@clipsyncloud.com", now);
	assert.equal(tooManyImapGuesses("ada@clipsyncloud.com", now), true);
	assert.equal(tooManyImapGuesses("bea@clipsyncloud.com", now), false);
	assert.equal(imapGuessKey(" Ada@clipsyncloud.com "), "ada@clipsyncloud.com");
	noteImapSuccess("ada@clipsyncloud.com");
	assert.equal(tooManyImapGuesses("ada@clipsyncloud.com", now), false);
	noteImapFailure("ada@clipsyncloud.com", now);
	assert.equal(tooManyImapGuesses("ada@clipsyncloud.com", now + 15 * 60 * 1000 + 1), false);
});

test("the global cap stops a spray and a broken clock refuses", () => {
	let window = { count: 0, resetAt: 0 };
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const spent = spendMailClientAuthGlobal(window, 1_000, 2, 60_000);
		window = spent.window;
		assert.equal(spent.allowed, true);
	}
	const blocked = spendMailClientAuthGlobal(window, 1_000, 2, 60_000);
	assert.equal(blocked.allowed, false);
	const reopened = spendMailClientAuthGlobal(blocked.window, blocked.window.resetAt, 2, 60_000);
	assert.equal(reopened.allowed, true);
	assert.equal(spendMailClientAuthGlobal(window, Number.NaN).allowed, false);
});
