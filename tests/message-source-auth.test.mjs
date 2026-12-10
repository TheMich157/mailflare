import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-message-source-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/components/messages/message-source-utils.ts")],
	outfile: join(outDir, "source.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});

const { summarizeMessageSource } = await import(pathToFileURL(join(outDir, "source.mjs")).href);

const ses = [
	"Return-Path: <bounce@mail.example.com>",
	"Received: from mail.example.com (mail.example.com [203.0.113.5]) by inbound-smtp.us-east-1.amazonaws.com with SMTP",
	"Authentication-Results: amazonses.com; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com; dmarc=pass header.from=example.com;",
	"X-SES-Receipt: abc",
	"From: News <news@example.com>",
	"To: me@example.org",
	"Subject: Hello",
	"",
	"Body",
].join("\r\n");

test("the original-message dialog trusts the same SES authentication block as the details panel", () => {
	const summary = summarizeMessageSource(ses);
	assert.equal(summary.spf.status, "PASS");
	assert.equal(summary.dkim.status, "PASS");
	assert.equal(summary.dmarc.status, "PASS");
	const forged = summarizeMessageSource([
		"Authentication-Results: attacker.example; spf=pass dkim=pass dmarc=pass",
		"From: News <news@example.com>",
		"Subject: Hello",
		"",
		"Body",
	].join("\r\n"));
	assert.equal(forged.spf, null);
	assert.equal(forged.dkim, null);
	assert.equal(forged.dmarc, null);
});
