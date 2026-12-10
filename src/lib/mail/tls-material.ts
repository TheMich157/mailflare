import { readFileSync } from "node:fs";

/**
 * `SMTP_TLS_KEY` and `SMTP_TLS_CERT` are a filesystem path, PEM text, or
 * base64 of that PEM. Railway variables cannot mount a file, so the PEM
 * itself (or its base64) is what the service stores.
 */
export function readTlsMaterial(value: string): Buffer {
	const text = value.trim();
	const pem = pemBytes(text);
	if (pem) return pem;
	return readFileSync(text);
}

export function tlsMaterialFromEnv(env: NodeJS.ProcessEnv = process.env): { key: Buffer; cert: Buffer } | null {
	const key = env.SMTP_TLS_KEY?.trim();
	const cert = env.SMTP_TLS_CERT?.trim();
	if (!key || !cert) return null;
	return { key: readTlsMaterial(key), cert: readTlsMaterial(cert) };
}

function pemBytes(value: string): Buffer | null {
	if (value.includes("-----BEGIN")) return Buffer.from(value.replace(/\\n/g, "\n"), "utf8");
	const compact = value.replace(/\s/g, "");
	if (compact.length < 80 || !/^[A-Za-z0-9+/=]+$/.test(compact)) return null;
	const decoded = Buffer.from(compact, "base64");
	return decoded.includes(Buffer.from("-----BEGIN")) ? decoded : null;
}
