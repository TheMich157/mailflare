import { clientMailBindPlan, smtpGreetingHostname } from "@/lib/mail/client-config";
import { createImapBackend } from "@/lib/mail/client-backend";
import { tlsMaterialFromEnv } from "@/lib/mail/tls-material";
import { listenImap } from "./imap-session";
import { startSubmissionListener } from "./submission";

/**
 * IMAP and authenticated SMTP for mail clients. Both stay off until a certificate
 * is configured, and each `0` port is skipped. The returned closers stop the sockets.
 */
export function startClientMailListeners(
	env: CloudflareEnv,
	options: { hostname?: string; onBound?: () => void } = {},
): { close: () => void }[] {
	const plan = clientMailBindPlan();
	if (!plan.length) {
		if (!process.env.SMTP_TLS_KEY?.trim() || !process.env.SMTP_TLS_CERT?.trim()) {
			console.warn("IMAP and SMTP submission are off until SMTP_TLS_KEY and SMTP_TLS_CERT are set.");
		}
		return [];
	}
	const material = tlsMaterialFromEnv();
	if (!material) return [];
	const backend = createImapBackend(env);
	const hostname = options.hostname?.trim() || smtpGreetingHostname();
	const closers: { close: () => void }[] = [];
	for (const listener of plan) {
		if (listener.kind === "imap") {
			const server = listenImap(backend, { port: listener.port, implicit: listener.implicit, tls: material, onBound: options.onBound });
			if (server) closers.push(server);
		} else {
			closers.push(startSubmissionListener(env, { port: listener.port, implicit: listener.implicit, tls: material, hostname, onBound: options.onBound }));
		}
	}
	return closers;
}
