import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-client-mail-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: {
		config: join(root, "src/lib/mail/client-config.ts"),
		discover: join(root, "src/lib/mail/autodiscover.ts"),
		tls: join(root, "src/lib/mail/tls-material.ts"),
	},
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	external: ["better-sqlite3", "drizzle-orm", "drizzle-orm/*"],
	logLevel: "silent",
});

const load = (name) => import(pathToFileURL(join(outDir, `${name}.mjs`)).href);
const config = await load("config");
const discover = await load("discover");
const tls = await load("tls");

test("clients are told the public port, and listeners stay off without a certificate", () => {
	const settings = config.clientMailSettings(
		{ appUrl: "https://mail.clipsyncloud.com", email: "ada@clipsyncloud.com" },
		{ MAIL_IMAP_PORT: "39421", MAIL_SMTP_PORT: "39422", MAIL_SMTP_SECURITY: "starttls", MAIL_SMTPS_PORT: "0" },
	);
	assert.equal(settings.displayName, "ClipSync Mail");
	assert.equal(settings.imap.host, "mail.clipsyncloud.com");
	assert.equal(settings.imap.port, 39421);
	assert.equal(settings.imap.security, "ssl");
	assert.equal(settings.smtp.port, 39422);
	assert.equal(settings.smtp.security, "starttls");
	assert.equal(settings.smtps, null);
	assert.deepEqual(config.clientMailBindPlan({}), []);
	assert.deepEqual(config.clientMailBindPlan({ SMTP_TLS_KEY: "/tls/key.pem", SMTP_TLS_CERT: "/tls/cert.pem", IMAP_PORT: "0", SUBMISSION_PORT: "2525" }), [
		{ kind: "imap", port: 143, implicit: false },
		{ kind: "submission", port: 465, implicit: true },
		{ kind: "submission", port: 2525, implicit: false },
	]);
});

test("an autodiscover host is not advertised as the mail host", () => {
	assert.equal(config.clientMailHost({ requestHost: "autodiscover.clipsyncloud.com" }, {}), "mail.clipsyncloud.com");
	assert.equal(config.clientMailHost({ requestHost: "0.0.0.0:8080" }, { MAIL_IMAP_HOST: "imap.example.com" }), "imap.example.com");
});

test("Outlook's mixed-case path and a hostile body stay bounded", () => {
	assert.equal(discover.canonicalDiscoveryPath("/Autodiscover/Autodiscover.xml"), "/autodiscover/autodiscover.xml");
	assert.equal(discover.canonicalDiscoveryPath("/.well-known/autoconfig/mail/config-v1.1.xml"), "/.well-known/autoconfig/mail/config-v1.1.xml");
	assert.equal(discover.readAutodiscoverEmail("<!DOCTYPE foo [<!ENTITY a 'x'>]><EMailAddress>a@b.co</EMailAddress>"), "");
	const xml = discover.autodiscoverResponse({ appUrl: "https://mail.clipsyncloud.com" }, "ada@clipsyncloud.com", { MAIL_IMAP_PORT: "993", MAIL_SMTP_PORT: "587" });
	assert.match(xml, /<Type>IMAP<\/Type>/);
	assert.match(xml, /<Server>mail\.clipsyncloud\.com<\/Server>/);
	assert.match(xml, /<LoginName>ada@clipsyncloud\.com<\/LoginName>/);
	assert.match(xml, /<Port>587<\/Port>/);
	const thunderbird = discover.autoconfigResponse({ appUrl: "https://mail.example.com", email: "a@example.com" }, {});
	assert.match(thunderbird, /<incomingServer type="imap">/);
	assert.match(thunderbird, /<socketType>STARTTLS<\/socketType>/);
});

test("the SMTP greeting is the configured host, not the container id", () => {
	assert.equal(config.smtpGreetingHostname({}), "mail.clipsyncloud.com");
	assert.equal(config.smtpGreetingHostname({ MAIL_SMTP_HOST: "smtp.example.com" }), "smtp.example.com");
	assert.equal(config.smtpGreetingHostname({ MAIL_HOSTNAME: "mail.example.com", MAIL_SMTP_HOST: "smtp.example.com" }), "mail.example.com");
	assert.equal(config.smtpGreetingHostname({ MAIL_HOSTNAME: "0.0.0.0", MAIL_SMTP_HOST: "" }), "mail.clipsyncloud.com");
});

test("the TLS material accepts PEM text, base64, and a file path", () => {
	const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
	assert.equal(tls.readTlsMaterial(`  ${pem}  `).toString("utf8"), pem.trim());
	assert.equal(tls.readTlsMaterial(pem.replace(/\n/g, "\\n")).toString("utf8"), pem);
	assert.equal(tls.readTlsMaterial(Buffer.from(pem).toString("base64")).toString("utf8"), pem);
	const dir = mkdtempSync(join(root, "tests", ".tmp-tls-"));
	try {
		const path = join(dir, "cert.pem");
		writeFileSync(path, pem);
		assert.equal(tls.readTlsMaterial(path).toString("utf8"), pem);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	assert.equal(tls.tlsMaterialFromEnv({}), null);
	const material = tls.tlsMaterialFromEnv({ SMTP_TLS_KEY: pem, SMTP_TLS_CERT: Buffer.from(pem).toString("base64") });
	assert.equal(material.key.toString("utf8"), pem.trim());
	assert.equal(material.cert.toString("utf8"), pem);
});
