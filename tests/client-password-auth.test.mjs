import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-client-password-auth-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/lib/auth/client-password-auth.ts")],
	outfile: join(outDir, "auth.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	logLevel: "silent",
});

const { parseBasicCredentials } = await import(pathToFileURL(join(outDir, "auth.mjs")).href);

test("parseBasicCredentials decodes email and UTF-8 passwords including colons", () => {
	const token = Buffer.from("alex.support@clipsyncloud.com:p@ss:wörd!", "utf8").toString("base64");
	const req = new Request("https://mail.clipsyncloud.com/.well-known/jmap", {
		headers: { Authorization: `Basic ${token}` },
	});
	assert.deepEqual(parseBasicCredentials(req), {
		username: "alex.support@clipsyncloud.com",
		password: "p@ss:wörd!",
	});
});

test("parseBasicCredentials ignores Bearer and malformed Basic headers", () => {
	const bearer = new Request("https://mail.clipsyncloud.com/.well-known/jmap", {
		headers: { Authorization: "Bearer mf_abc123" },
	});
	assert.equal(parseBasicCredentials(bearer), null);

	const noColon = new Request("https://mail.clipsyncloud.com/.well-known/jmap", {
		headers: { Authorization: `Basic ${Buffer.from("just-a-token").toString("base64")}` },
	});
	assert.equal(parseBasicCredentials(noColon), null);
});
