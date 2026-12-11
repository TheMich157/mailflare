import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-company-lock-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export {
				COMPANY_NAME,
				COMPANY_PRIMARY_DOMAIN,
				COMPANY_HR_SUBDOMAIN,
				isPermittedCompanyDomain,
				isCompanyEmailAddress,
				getCompanyDomainLockError,
				getCompanyEmailSignInError,
			} from "./src/lib/company/company-config.ts";
			export { presentAppName, PRODUCT_NAME } from "./src/lib/branding/product-name.ts";
			export { clientMailSettings } from "./src/lib/mail/client-config.ts";
		`,
		resolveDir: root,
		sourcefile: "company-lock-entry.ts",
	},
	outfile: join(outDir, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const mod = await import(pathToFileURL(join(outDir, "entry.mjs")).href);

test("company domain lock permits only clipsyncloud.com and hr.clipsyncloud.com", () => {
	assert.equal(mod.isPermittedCompanyDomain("clipsyncloud.com"), true);
	assert.equal(mod.isPermittedCompanyDomain("CLIPSYNCLOUD.COM."), true);
	assert.equal(mod.isPermittedCompanyDomain("hr.clipsyncloud.com"), true);
	assert.equal(mod.getCompanyDomainLockError("clipsyncloud.com"), null);
	assert.equal(mod.getCompanyDomainLockError("hr.clipsyncloud.com"), null);

	for (const blocked of [
		"gmail.com",
		"example.com",
		"evilclipsyncloud.com",
		"billing.clipsyncloud.com",
		"support.clipsyncloud.com",
		"sub.hr.clipsyncloud.com",
	]) {
		assert.equal(mod.isPermittedCompanyDomain(blocked), false, `${blocked} should be blocked`);
		assert.match(mod.getCompanyDomainLockError(blocked) ?? "", /ClipSync Cloud/);
	}
});

test("company email sign-in guard blocks external and suffix-spoofed domains", () => {
	assert.equal(mod.isCompanyEmailAddress("michael@clipsyncloud.com"), true);
	assert.equal(mod.isCompanyEmailAddress("alex.support@clipsyncloud.com"), true);
	assert.equal(mod.isCompanyEmailAddress("mail@hr.clipsyncloud.com"), true);
	assert.equal(mod.getCompanyEmailSignInError("michael@clipsyncloud.com"), null);

	for (const blocked of [
		"user@gmail.com",
		"admin@example.com",
		"attacker@evilclipsyncloud.com",
		"not-an-email",
	]) {
		assert.equal(mod.isCompanyEmailAddress(blocked), false, `${blocked} should be rejected`);
		assert.match(mod.getCompanyEmailSignInError(blocked) ?? "", /ClipSync Cloud/);
	}
});

test("branding defaults map upstream Mailflare and Flectar names to ClipSync Mail", () => {
	assert.equal(mod.PRODUCT_NAME, "ClipSync Mail");
	assert.equal(mod.presentAppName(""), "ClipSync Mail");
	assert.equal(mod.presentAppName("Mailflare"), "ClipSync Mail");
	assert.equal(mod.presentAppName("Flectar Mail"), "ClipSync Mail");
	assert.equal(mod.presentAppName("ClipSync Internal"), "ClipSync Internal");

	const mailCfg = mod.clientMailSettings({ appUrl: "https://mail.clipsyncloud.com" });
	assert.equal(mailCfg.displayName, "ClipSync Mail");
});
