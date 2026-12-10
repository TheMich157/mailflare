import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-domain-policy-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/lib/company/domain-policy.ts")],
	outfile: join(outDir, "policy.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
});

const { initialUseAllDomains } = await import(pathToFileURL(join(outDir, "policy.mjs")).href);

test("a department subdomain mailbox stays on that subdomain", () => {
	assert.equal(initialUseAllDomains({
		companyPolicy: false,
		isOfficialHolder: true,
		mailboxType: "shared",
		hostname: "hr.clipsyncloud.com",
	}), false);
	assert.equal(initialUseAllDomains({
		companyPolicy: true,
		isOfficialHolder: false,
		mailboxType: "personal",
		hostname: "support.clipsyncloud.com",
	}), false);
});

test("a shared inbox never claims the apex or sibling domains", () => {
	assert.equal(initialUseAllDomains({
		companyPolicy: false,
		isOfficialHolder: true,
		mailboxType: "shared",
		hostname: "clipsyncloud.com",
	}), false);
});

test("a personal apex mailbox keeps the historical default unless company policy says otherwise", () => {
	assert.equal(initialUseAllDomains({
		companyPolicy: false,
		isOfficialHolder: false,
		mailboxType: "personal",
		hostname: "one.test",
	}), true);
	assert.equal(initialUseAllDomains({
		companyPolicy: true,
		isOfficialHolder: false,
		mailboxType: "personal",
		hostname: "clipsyncloud.com",
	}), false);
	assert.equal(initialUseAllDomains({
		companyPolicy: true,
		isOfficialHolder: true,
		mailboxType: "personal",
		hostname: "clipsyncloud.com",
	}), true);
});
