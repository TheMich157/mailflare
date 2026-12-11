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

const {
	canUseAllDomainsPolicy,
	getApexPolicyError,
	getDepartmentBadgeLabel,
	hasDepartmentSuffix,
	isOfficialHolder,
	isOfficialHolderApexAddress,
	resolvedUseAllDomains,
} = await import(pathToFileURL(join(outDir, "policy.mjs")).href);

test("an official holder is an admin personal mailbox", () => {
	assert.equal(isOfficialHolder({ role: "admin", mailboxType: "personal" }), true);
	assert.equal(isOfficialHolder({ role: "admin" }), true);
	assert.equal(isOfficialHolder({ role: "admin", mailboxType: "shared" }), false);
	assert.equal(isOfficialHolder({ role: "user", mailboxType: "personal" }), false);
	assert.equal(isOfficialHolderApexAddress({ email: "michael@clipsyncloud.com", role: "admin" }), true);
	assert.equal(isOfficialHolderApexAddress({ email: "alex.support@clipsyncloud.com", role: "admin" }), false);
});

test("only hr.<domain> is allowed as a subdomain", () => {
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "shared", hostname: "hr.clipsyncloud.com", localPart: "mail" }), false);
	assert.equal(resolvedUseAllDomains({ role: "user", mailboxType: "personal", hostname: "hr.clipsyncloud.com", localPart: "alex", requested: true }), false);
	assert.equal(getApexPolicyError({ hostname: "hr.clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal", localPart: "alex" }), null);
	assert.equal(getApexPolicyError({ hostname: "hr.clipsyncloud.com", isOfficialHolder: false, mailboxType: "shared", localPart: "mail" }), null);
	assert.match(getApexPolicyError({ hostname: "billing.clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal", localPart: "mir" }), /Only the hr subdomain/);
	assert.match(getApexPolicyError({ hostname: "support.clipsyncloud.com", isOfficialHolder: true, mailboxType: "shared", localPart: "mail" }), /Only the hr subdomain/);
});

test("non-HR staff use name.department@domain on apex while plain name@domain stays Official Holders only", () => {
	assert.equal(hasDepartmentSuffix("alex.support"), true);
	assert.equal(hasDepartmentSuffix("mir.billing"), true);
	assert.equal(hasDepartmentSuffix("michael"), false);
	assert.equal(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal", localPart: "alex.support" }), null);
	assert.equal(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal", localPart: "mir.billing" }), null);
	assert.match(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal", localPart: "alex.hr" }), /hr subdomain/);
	assert.match(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: false, mailboxType: "personal", localPart: "alex" }), /Official Holders/);
	assert.equal(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: true, mailboxType: "personal", localPart: "michael" }), null);
	assert.deepEqual(getDepartmentBadgeLabel("alex.support@clipsyncloud.com"), { kind: "department", label: "support" });
	assert.deepEqual(getDepartmentBadgeLabel("mail@hr.clipsyncloud.com"), { kind: "subdomain", label: "hr." });
	assert.equal(getDepartmentBadgeLabel("michael@clipsyncloud.com"), null);
});

test("shared inboxes work on apex for non-HR departments and on hr subdomain for HR, and never claim all domains", () => {
	assert.equal(canUseAllDomainsPolicy({ isOfficialHolder: true, mailboxType: "shared", primaryHostname: "clipsyncloud.com" }), false);
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "shared", hostname: "clipsyncloud.com", localPart: "support" }), false);
	assert.equal(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: false, mailboxType: "shared", localPart: "support" }), null);
	assert.match(getApexPolicyError({ hostname: "clipsyncloud.com", isOfficialHolder: false, mailboxType: "shared", localPart: "hr" }), /hr subdomain/);
});

test("only an official holder on plain apex can opt into every domain", () => {
	assert.equal(resolvedUseAllDomains({ role: "user", mailboxType: "personal", hostname: "clipsyncloud.com", localPart: "alex.support", requested: true }), false);
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "personal", hostname: "clipsyncloud.com", localPart: "alex.support", requested: true }), false);
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "personal", hostname: "clipsyncloud.com", localPart: "michael" }), true);
	assert.equal(resolvedUseAllDomains({ role: "admin", mailboxType: "personal", hostname: "clipsyncloud.com", localPart: "michael", requested: false }), false);
});
