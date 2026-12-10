/**
 * What Autodiscover, Thunderbird and the settings page tell a mail client.
 * The bind ports (`IMAP_PORT`, `SUBMISSION_PORT`) can differ from the ports
 * clients dial: a Railway TCP proxy publishes a high port that forwards to the
 * standard port inside the container. `MAIL_*` is the public address.
 */

export type MailSocketSecurity = "ssl" | "starttls";

export type MailEndpoint = {
	host: string;
	port: number;
	security: MailSocketSecurity;
};

export type ClientMailSettings = {
	displayName: string;
	domains: string[];
	imap: MailEndpoint;
	smtp: MailEndpoint;
	/** Implicit TLS submission. Null when `MAIL_SMTPS_PORT=0`. */
	smtps: MailEndpoint | null;
};

const BIND_HOSTS = new Set(["0.0.0.0", "::", "localhost", "127.0.0.1", "[::1]"]);

export type ClientMailBind = { kind: "imap" | "submission"; port: number; implicit: boolean };

/**
 * Listeners the Node process opens. Empty when `SMTP_TLS_KEY` or `SMTP_TLS_CERT`
 * is missing: passwords are not accepted on a socket that cannot do TLS.
 * `0` omits that listener. These are bind ports, not the public `MAIL_*` ports.
 */
export function clientMailBindPlan(env: NodeJS.ProcessEnv = process.env): ClientMailBind[] {
	if (!env.SMTP_TLS_KEY?.trim() || !env.SMTP_TLS_CERT?.trim()) return [];
	const plan: ClientMailBind[] = [];
	const add = (kind: ClientMailBind["kind"], port: number, implicit: boolean) => {
		if (port > 0) plan.push({ kind, port, implicit });
	};
	add("imap", envPort(env.IMAP_PORT, 993), true);
	add("imap", envPort(env.IMAP_PORT_STARTTLS, 143), false);
	add("submission", envPort(env.SMTPS_PORT, 465), true);
	add("submission", envPort(env.SUBMISSION_PORT, 587), false);
	return plan;
}

export function envPort(value: string | undefined, fallback: number): number {
	if (value === undefined || value.trim() === "") return fallback;
	const port = Number(value);
	if (!Number.isInteger(port) || port < 0 || port > 65535) return fallback;
	return port;
}

function cleanHost(value: string | null | undefined): string {
	if (!value) return "";
	let host = value.trim().toLowerCase();
	host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
	host = host.replace(/\/.*$/, "");
	if (host.startsWith("[")) {
		const end = host.indexOf("]");
		return end >= 0 ? host.slice(1, end) : host;
	}
	return host.replace(/:\d+$/, "");
}

function usableHost(value: string | null | undefined): string {
	const host = cleanHost(value);
	return host && !BIND_HOSTS.has(host) ? host : "";
}

/**
 * Hostname clients should dial. An Autodiscover host (`autodiscover.example.com`)
 * is not the mail host, so it becomes `mail.example.com` when nothing else is set.
 */
/**
 * Name announced in the SMTP greeting and EHLO. Unset, smtp-server reports
 * `os.hostname()`, which on Railway is the container id. `MAIL_HOSTNAME`
 * wins, then the public SMTP host, then the ClipSync mail host.
 */
export function smtpGreetingHostname(env: NodeJS.ProcessEnv = process.env): string {
	return usableHost(env.MAIL_HOSTNAME) || usableHost(env.MAIL_SMTP_HOST) || "mail.clipsyncloud.com";
}

export function clientMailHost(input: { appUrl?: string | null; requestHost?: string | null }, env: NodeJS.ProcessEnv = process.env): string {
	const configured = usableHost(env.MAIL_IMAP_HOST) || usableHost(env.MAIL_HOSTNAME);
	if (configured) return configured;
	const app = usableHost(input.appUrl);
	if (app) return app;
	const request = usableHost(input.requestHost);
	const discovery = request.match(/^(?:autodiscover|autoconfig)\.(.+)$/);
	if (discovery) return `mail.${discovery[1]}`;
	return request || "localhost";
}

function security(value: string | undefined, port: number): MailSocketSecurity {
	const name = value?.trim().toLowerCase();
	if (name === "ssl" || name === "tls" || name === "implicit") return "ssl";
	if (name === "starttls") return "starttls";
	return port === 143 || port === 587 ? "starttls" : "ssl";
}

function domainsFor(host: string, email?: string): string[] {
	const found = new Set<string>();
	const emailDomain = email?.split("@")[1]?.trim().toLowerCase();
	if (emailDomain) found.add(emailDomain);
	const stripped = host.replace(/^(?:mail|imap|smtp|autodiscover|autoconfig)\./, "");
	if (stripped) found.add(stripped);
	if (host) found.add(host);
	return [...found];
}

export function clientMailSettings(
	input: { appUrl?: string | null; requestHost?: string | null; email?: string | null } = {},
	env: NodeJS.ProcessEnv = process.env,
): ClientMailSettings {
	const host = clientMailHost(input, env);
	const smtpHost = usableHost(env.MAIL_SMTP_HOST) || host;
	const imapPort = envPort(env.MAIL_IMAP_PORT, 993);
	const smtpPort = envPort(env.MAIL_SMTP_PORT, 587);
	const smtpsPort = envPort(env.MAIL_SMTPS_PORT, 465);
	const domains = domainsFor(host, input.email ?? undefined);
	const clipSync = domains.some((domain) => domain === "clipsyncloud.com" || domain.endsWith(".clipsyncloud.com"));
	return {
		displayName: clipSync ? "ClipSync Mail" : "Mailflare",
		domains,
		imap: { host, port: imapPort || 993, security: security(env.MAIL_IMAP_SECURITY, imapPort || 993) },
		smtp: { host: smtpHost, port: smtpPort || 587, security: security(env.MAIL_SMTP_SECURITY, smtpPort || 587) },
		smtps: smtpsPort > 0 ? { host: smtpHost, port: smtpsPort, security: "ssl" } : null,
	};
}
