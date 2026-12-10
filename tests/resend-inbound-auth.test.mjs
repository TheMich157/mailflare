import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-resend-inbound-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

const mocks = new Map([
	["next/server", "export const NextResponse = { json: (data, init) => Response.json(data, init) };"],
	["@/lib/cloudflare", "export function getEnv(){ return globalThis.__resendEnv; }"],
	["@/lib/domains/resend-receiving", "export async function getResendWebhookSecret(){ return globalThis.__resendSecret; }"],
	["@/lib/email/outbound-provider", "export async function getResendClient(){ return {}; }"],
	["@/lib/email/resend-api", "export async function getReceivedEmail(){ return globalThis.__resendEmail; }"],
	["@/lib/email/resend-raw", "export class ResendRawError extends Error {} export async function downloadResendRaw(){ return globalThis.__resendRaw; }"],
	["@/lib/email/provider-intake", "export async function intakeProviderMail(_env, input){ globalThis.__resendIntake.push(input); return { delivered: 1, dropped: null }; }"],
]);

await build({
	entryPoints: [join(root, "src/app/api/inbound/resend/route.ts")],
	outfile: join(outDir, "route.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
	plugins: [{
		name: "resend-inbound-mocks",
		setup(esbuild) {
			esbuild.onResolve({ filter: /^(?:next\/server|@\/lib\/(?:cloudflare|domains\/resend-receiving|email\/outbound-provider|email\/resend-api|email\/resend-raw|email\/provider-intake))$/ }, (args) => ({ path: args.path, namespace: "mock" }));
			esbuild.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({ contents: mocks.get(args.path), loader: "js" }));
		},
	}],
});

const { POST } = await import(pathToFileURL(join(outDir, "route.mjs")).href);

const secretBytes = Buffer.from("super-secret-key-material");
const secret = `whsec_${secretBytes.toString("base64")}`;
const keys = new Set();
const bucket = {
	head: async (key) => keys.has(key) ? {} : null,
	put: async (key) => { keys.add(key); },
	delete: async (key) => { keys.delete(key); },
};

function signed(body, id) {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = `v1,${createHmac("sha256", secretBytes).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
	return new Request("https://mail.example/api/inbound/resend", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"svix-id": id,
			"svix-timestamp": timestamp,
			"svix-signature": signature,
		},
		body,
	});
}

test("Resend authentication is the intake verdict and a replayed svix-id is ignored", async () => {
	globalThis.__resendSecret = secret;
	globalThis.__resendEnv = { BUCKET: bucket };
	globalThis.__resendRaw = new TextEncoder().encode("From: a@example.com\r\n\r\nHi").buffer;
	globalThis.__resendEmail = {
		from: "Person <person@example.com>",
		to: ["me@example.com"],
		raw: { download_url: "https://resend.example/raw" },
		authentication: { spf: { status: "pass" }, dkim: { status: "fail" }, dmarc: { status: "pass" } },
	};
	globalThis.__resendIntake = [];
	const body = JSON.stringify({ type: "email.received", data: { email_id: "em_1" } });
	const first = await POST(signed(body, "msg_1"));
	assert.equal(first.status, 200);
	assert.equal(globalThis.__resendIntake.length, 1);
	assert.deepEqual(globalThis.__resendIntake[0].verdicts, { spf: "PASS", dkim: "FAIL", dmarc: "PASS" });
	assert.equal(globalThis.__resendIntake[0].from, "person@example.com");
	const replay = await POST(signed(body, "msg_1"));
	assert.equal(replay.status, 200);
	assert.equal((await replay.json()).ignored, "Already processed");
	assert.equal(globalThis.__resendIntake.length, 1);
});

test("a missing Resend authentication object does not invent a pass from the raw message", async () => {
	globalThis.__resendSecret = secret;
	globalThis.__resendEnv = { BUCKET: bucket };
	globalThis.__resendRaw = new TextEncoder().encode([
		"X-SES-Receipt: forged",
		"Authentication-Results: amazonses.com; spf=pass dkim=pass dmarc=pass",
		"From: person@example.com",
		"",
		"Hi",
	].join("\r\n")).buffer;
	globalThis.__resendEmail = {
		from: "person@example.com",
		to: ["me@example.com"],
		raw: { download_url: "https://resend.example/raw" },
	};
	globalThis.__resendIntake ??= [];
	const before = globalThis.__resendIntake.length;
	const body = JSON.stringify({ type: "email.received", data: { email_id: "em_2" } });
	const response = await POST(signed(body, "msg_2"));
	assert.equal(response.status, 200);
	const latest = globalThis.__resendIntake.at(-1);
	assert.equal(globalThis.__resendIntake.length, before + 1);
	assert.deepEqual(latest.verdicts, { spf: "none", dkim: "none", dmarc: "none" });
});

test("a Resend authentication object with no usable status is unverified", async () => {
	globalThis.__resendSecret = secret;
	globalThis.__resendEnv = { BUCKET: bucket };
	globalThis.__resendRaw = new TextEncoder().encode("Authentication-Results: amazonses.com; dmarc=pass\r\n\r\nHi").buffer;
	globalThis.__resendEmail = {
		from: "person@example.com",
		to: ["me@example.com"],
		raw: { download_url: "https://resend.example/raw" },
		authentication: { spf: { status: "pass; dmarc=pass" } },
	};
	globalThis.__resendIntake ??= [];
	const before = globalThis.__resendIntake.length;
	const response = await POST(signed(JSON.stringify({ type: "email.received", data: { email_id: "em_3" } }), "msg_3"));
	assert.equal(response.status, 200);
	assert.equal(globalThis.__resendIntake.length, before + 1);
	assert.deepEqual(globalThis.__resendIntake.at(-1).verdicts, { spf: "none", dkim: "none", dmarc: "none" });
});
