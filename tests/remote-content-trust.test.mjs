import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-remote-trust-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/components/messages/use-remote-content-utils.ts")],
	outfile: join(outDir, "remote.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});

const { isTrustedCompanyMessage, trustedDmarcPassed } = await import(pathToFileURL(join(outDir, "remote.mjs")).href);

test("remote images auto-load for sent mail and a trusted DMARC pass only", () => {
	const signals = JSON.stringify([{ id: "dmarc_passed", score: -8 }]);
	assert.equal(trustedDmarcPassed(signals), true);
	assert.equal(trustedDmarcPassed(JSON.stringify([{ id: "spf_passed" }])), false);
	assert.equal(trustedDmarcPassed(null), false);
	assert.equal(isTrustedCompanyMessage({ outbound: true, spam: false, dmarcPassed: false }), true);
	assert.equal(isTrustedCompanyMessage({ outbound: true, spam: true, dmarcPassed: true }), false);
	assert.equal(isTrustedCompanyMessage({ outbound: false, dmarcPassed: true }), true);
	assert.equal(isTrustedCompanyMessage({ outbound: false, dmarcPassed: false }), false);
	assert.equal(isTrustedCompanyMessage({ outbound: false }), false);
});
