import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-jmap-origin-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/lib/jmap/public-origin.ts")],
	outfile: join(outDir, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
});
const { publicJmapOrigin } = await import(pathToFileURL(join(outDir, "entry.mjs")).href);

const bound = (headers) => new Request("https://0.0.0.0:8080/.well-known/jmap", { headers });

test("APP_URL is the origin JMAP advertises", () => {
	assert.equal(publicJmapOrigin(bound({ host: "mail.clipsyncloud.com" }), "https://mail.clipsyncloud.com/"), "https://mail.clipsyncloud.com");
});

test("a bind-address request uses the public host", () => {
	assert.equal(
		publicJmapOrigin(bound({ "x-forwarded-host": "mail.clipsyncloud.com", "x-forwarded-proto": "https" })),
		"https://mail.clipsyncloud.com",
	);
	assert.equal(publicJmapOrigin(bound({ host: "mail.clipsyncloud.com" }), "not a url"), "https://mail.clipsyncloud.com");
});

test("a public request URL is kept", () => {
	const request = new Request("https://mail.example.com/jmap/session");
	assert.equal(publicJmapOrigin(request), "https://mail.example.com");
});

test("the proxy hop wins over a client-supplied forwarded host", () => {
	assert.equal(
		publicJmapOrigin(bound({ "x-forwarded-host": "evil.example, mail.clipsyncloud.com", "x-forwarded-proto": "https, http" })),
		"http://mail.clipsyncloud.com",
	);
});
