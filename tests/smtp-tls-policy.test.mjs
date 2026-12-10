import assert from "node:assert/strict";
import test from "node:test";
import { isProductionDeploy, plainSmtpWarning, smtpTlsRejectsUnauthorized } from "../server/runtime/production.ts";

test("production ignores a request to skip relay certificate checks", () => {
	assert.equal(smtpTlsRejectsUnauthorized({ NODE_ENV: "production", SMTP_TLS_REJECT_UNAUTHORIZED: "false" }), true);
	assert.equal(smtpTlsRejectsUnauthorized({ RAILWAY_ENVIRONMENT: "production", SMTP_TLS_REJECT_UNAUTHORIZED: "false" }), true);
	assert.equal(smtpTlsRejectsUnauthorized({ NODE_ENV: "development", SMTP_TLS_REJECT_UNAUTHORIZED: "false" }), false);
	assert.equal(smtpTlsRejectsUnauthorized({ NODE_ENV: "test" }), true);
});

test("a deployed listener without a certificate warns that STARTTLS is off", () => {
	assert.equal(plainSmtpWarning(true, { NODE_ENV: "production" }), null);
	assert.equal(plainSmtpWarning(false, { NODE_ENV: "development" }), null);
	assert.match(plainSmtpWarning(false, { NODE_ENV: "production" }) ?? "", /STARTTLS/);
	assert.equal(isProductionDeploy({ RAILWAY_SERVICE_ID: "svc" }), true);
});
