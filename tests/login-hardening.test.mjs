import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app } = await loadApp("login-hardening", `
	export { hashPassword, verifyPassword, PASSWORDLESS_PASSWORD_HASH } from "./src/lib/auth/password.ts";
	export { allowAccountLoginAttempt, allowLoginAttempt, allowDeviceLoginAttempt } from "./src/lib/auth/rate-limit.ts";
	export { openRateLimiter } from "./server/runtime/misc.ts";
`);

function limiter(max) {
	const counts = new Map();
	return {
		async limit({ key }) {
			const next = (counts.get(key) ?? 0) + 1;
			counts.set(key, next);
			return { success: next <= max };
		},
	};
}

test("a missing or passkey-only password hash still pays for a bcrypt compare", () => {
	const hash = app.hashPassword("correct horse battery");
	verifyWarmup(hash);
	const real = elapsed(() => app.verifyPassword("wrong", hash));
	const missing = elapsed(() => app.verifyPassword("wrong", null));
	const passkey = elapsed(() => app.verifyPassword("wrong", app.PASSWORDLESS_PASSWORD_HASH));
	assert.equal(app.verifyPassword("wrong", null), false);
	assert.equal(app.verifyPassword("wrong", app.PASSWORDLESS_PASSWORD_HASH), false);
	assert.equal(app.verifyPassword("correct horse battery", hash), true);
	assert.ok(missing > real * 0.4, `missing-user compare took ${missing}ms, a real hash took ${real}ms`);
	assert.ok(passkey > real * 0.4, `passkey-only compare took ${passkey}ms, a real hash took ${real}ms`);
});

test("login guesses against one account share a budget across addresses", async () => {
	const env = { LOGIN_RATE_LIMIT: limiter(2) };
	assert.equal(await app.allowAccountLoginAttempt(env, "Ada@One.test"), true);
	assert.equal(await app.allowAccountLoginAttempt(env, "ada@one.test"), true);
	assert.equal(await app.allowAccountLoginAttempt(env, "ada@one.test"), false);
	assert.equal(await app.allowAccountLoginAttempt(env, "bea@one.test"), true);
	assert.equal(await app.allowAccountLoginAttempt({}, "ada@one.test"), false);
});

test("login and reset limits fail closed without a limiter and keep each proxy client in its own bucket", async () => {
	const request = (ip, forged) => new Request("https://mail.example/api/auth/login", {
		headers: { "x-mailflare-client-ip": ip, "x-forwarded-for": forged },
	});
	const env = { LOGIN_RATE_LIMIT: limiter(1) };
	assert.equal(await app.allowLoginAttempt(env, request("203.0.113.8", "9.9.9.9")), true);
	assert.equal(await app.allowLoginAttempt(env, request("203.0.113.8", "8.8.8.8")), false);
	assert.equal(await app.allowLoginAttempt(env, request("203.0.113.9", "9.9.9.9")), true);
	assert.equal(await app.allowLoginAttempt({}, request("203.0.113.10", "9.9.9.9")), false);
	assert.equal(await app.allowDeviceLoginAttempt({}, request("203.0.113.10", "9.9.9.9")), false);
	const broken = { LOGIN_RATE_LIMIT: { limit: async () => { throw new Error("down"); } } };
	assert.equal(await app.allowLoginAttempt(broken, request("203.0.113.11", "9.9.9.9")), false);
	const memory = app.openRateLimiter(1, 60);
	assert.equal((await memory.limit({ key: "reset:203.0.113.8" })).success, true);
	assert.equal((await memory.limit({ key: "reset:203.0.113.8" })).success, false);
	assert.equal((await memory.limit({ key: "" })).success, false);
	const clock = Date.now;
	Date.now = () => { throw new Error("clock"); };
	try {
		assert.equal((await memory.limit({ key: "reset:203.0.113.12" })).success, false);
	} finally {
		Date.now = clock;
	}
});

function verifyWarmup(hash) {
	app.verifyPassword("warmup", hash);
}

function elapsed(run) {
	const start = process.hrtime.bigint();
	run();
	return Number(process.hrtime.bigint() - start) / 1e6;
}
