/** A deployed process: production, or any host Railway has marked as a service. */
export function isProductionDeploy(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.NODE_ENV === "production") return true;
	return Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID);
}

/**
 * Whether outbound SMTP verifies the relay certificate. A production process
 * ignores `SMTP_TLS_REJECT_UNAUTHORIZED=false`; a private CA belongs in the
 * trust store instead.
 */
export function smtpTlsRejectsUnauthorized(env: NodeJS.ProcessEnv = process.env): boolean {
	if (isProductionDeploy(env)) return true;
	return env.SMTP_TLS_REJECT_UNAUTHORIZED !== "false";
}

/** Logged once when a deployed listener accepts mail with no STARTTLS certificate. */
export function plainSmtpWarning(hasCertificate: boolean, env: NodeJS.ProcessEnv = process.env): string | null {
	if (hasCertificate || !isProductionDeploy(env)) return null;
	return "Inbound SMTP is not offering STARTTLS because SMTP_TLS_KEY and SMTP_TLS_CERT are unset. Mail from the internet can be read on the path to this server. Mount a certificate and a private key and set both variables to those files.";
}
