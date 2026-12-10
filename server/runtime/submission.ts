import { readFileSync } from "node:fs";
import { SMTPServer } from "smtp-server";
import type { SMTPServerAuthentication, SMTPServerSession } from "smtp-server";
import { authenticateMailClient, deliverSubmittedMail } from "@/lib/mail/client-backend";
import type { MailClientAccount } from "@/lib/mail/client-types";

const MAX_CLIENTS = 100;
const SOCKET_TIMEOUT_MS = 60_000;
const MAX_SIZE = 25 * 1024 * 1024;

/**
 * Authenticated SMTP for mail clients. Implicit TLS (465) or STARTTLS (587).
 * AUTH is refused before the socket is encrypted. The account password is never
 * accepted: `deliverSubmittedMail` goes through an app password.
 */
export function startSubmissionListener(
	env: CloudflareEnv,
	options: { port: number; host?: string; implicit: boolean; tls: { keyPath: string; certPath: string }; hostname?: string; onBound?: () => void },
): { close: () => void } {
	const key = readFileSync(options.tls.keyPath);
	const cert = readFileSync(options.tls.certPath);
	const accounts = new WeakMap<SMTPServerSession, MailClientAccount>();
	const server = new SMTPServer({
		secure: options.implicit,
		key,
		cert,
		name: options.hostname,
		authMethods: ["PLAIN", "LOGIN"],
		size: MAX_SIZE,
		banner: "Mailflare",
		maxClients: MAX_CLIENTS,
		socketTimeout: SOCKET_TIMEOUT_MS,
		hideSTARTTLS: options.implicit,
		onAuth(auth: SMTPServerAuthentication, session: SMTPServerSession, callback) {
			if (!options.implicit && !session.secure) {
				callback(Object.assign(new Error("Must issue a STARTTLS command first"), { responseCode: 538 }));
				return;
			}
			authenticateMailClient(env, "submission", auth.username ?? "", auth.password ?? "", session.remoteAddress ?? "").then((account) => {
				if (!account) {
					callback(Object.assign(new Error("Authentication failed"), { responseCode: 535 }));
					return;
				}
				accounts.set(session, account);
				callback(null, { user: account.email });
			}).catch((error) => {
				console.error("Submission authentication failed", error);
				callback(Object.assign(new Error("Temporary failure, try again later"), { responseCode: 451 }));
			});
		},
		onData(stream, session, callback) {
			const chunks: Buffer[] = [];
			stream.on("data", (chunk: Buffer) => chunks.push(chunk));
			stream.on("end", () => {
				if (stream.sizeExceeded) {
					callback(Object.assign(new Error("Message exceeds size limit"), { responseCode: 552 }));
					return;
				}
				const account = accounts.get(session);
				const mailFrom = session.envelope.mailFrom;
				const from = mailFrom ? mailFrom.address : "";
				const recipients = session.envelope.rcptTo.map((recipient) => recipient.address);
				if (!account || !from || recipients.length === 0) {
					callback(Object.assign(new Error("Authentication required"), { responseCode: 530 }));
					return;
				}
				deliverSubmittedMail(env, account, { from, recipients, raw: Buffer.concat(chunks) }).then(
					() => callback(),
					(error: unknown) => {
						const message = error instanceof Error ? error.message : "Send failed";
						const code = typeof error === "object" && error && "responseCode" in error ? Number((error as { responseCode: number }).responseCode) : 550;
						console.error("Submission delivery failed", error);
						callback(Object.assign(new Error(message), { responseCode: Number.isInteger(code) ? code : 550 }));
					},
				);
			});
		},
	});
	server.on("error", (error) => console.error(`Submission listener on ${options.port} failed`, error));
	server.listen(options.port, options.host ?? "0.0.0.0", () => {
		console.log(`SMTP submission ${options.implicit ? "implicit TLS" : "STARTTLS"} listening on ${options.host ?? "0.0.0.0"}:${options.port}`);
		options.onBound?.();
	});
	return server;
}
