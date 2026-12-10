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

const { canUseAllDomainsPolicy, getApexPolicyError, isOfficialHolder, resolvedUseAllDomains } = await import(pathToFileURL(join(outDir, "policy.mjs")).href);

test("an official holder is an admin personal mailbox", () => {
	assert.equal(isOfficialHolder({ role: "admin", mailboxType: "personal" }), true);
	assert.equal(isOfficialHolder({ role: "admin" }), true);
	assert.equal(isOfficialHolder({ role: "admin", mailboxType: "shared" }), false);
	assert.equal(isOfficialHolder({ role: "user", mailboxType: "personal" }), false);
});

test("a department subdomain mailbox stays on that subdomain", () => {
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "shared", hostname: "hr.clipsyncloud.com" }), false);
	assert.equal(resolvedUseAllDomains({ role: "user", mailboxType: "personal", hostname: "support.clipsyncloud.com", requested: true }), false);
	assert.equal(getApexPolicyError({ hostname: "hr.clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal" }), null);
});

test("a shared inbox never claims the apex or sibling domains", () => {
	assert.equal(canUseAllDomainsPolicy({ isOfficialHolder: true, mailboxType: "shared", primaryHostname: "clipsyncloud.com" }), false);
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "shared", hostname: "clipsyncloud.com" }), false);
	assert.match(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: true, mailboxType: "shared" }), /Shared department/);
});

test("only an official holder on the apex can opt into every domain", () => {
	assert.equal(resolvedUseAllDomains({ role: "user", mailboxType: "personal", hostname: "one.test" }), false);
	assert.equal(resolvedUseAllDomains({ role: "user", mailboxType: "personal", hostname: "clipsyncloud.com", requested: true }), false);
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "personal", hostname: "clipsyncloud.com" }), true);
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "personal", hostname: "clipsyncloud.com", requested: false }), false);
	assert.match(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal" }), /Official Holders/);
	assert.equal(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: true, mailboxType: "personal" }), null);
});
