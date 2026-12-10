import { getDomain } from "tldts";

/**
 * Returns true when `hostname` is an apex / registrable domain (e.g. `clipsyncloud.com`)
 * and false when it is a subdomain (e.g. `hr.clipsyncloud.com`, `support.clipsyncloud.com`).
 */
export function isApexHostname(hostname: string): boolean {
	const clean = hostname.trim().toLowerCase().replace(/\.+$/, "");
	if (!clean) return false;
	const registrable = getDomain(clean);
	if (registrable) return registrable === clean;
	return clean.split(".").length <= 2;
}

/**
 * Returns true when an email address belongs to an apex domain (e.g. `name@clipsyncloud.com`).
 */
export function isApexEmail(email: string): boolean {
	const at = email.lastIndexOf("@");
	if (at === -1) return false;
	return isApexHostname(email.slice(at + 1));
}

/**
 * Extracts the department subdomain label from an email or hostname, if any.
 * Example: `mail@hr.clipsyncloud.com` -> `"hr"`, `mich@clipsyncloud.com` -> `null`.
 */
export function getDepartmentSubdomainLabel(emailOrHostname: string): string | null {
	const host = (emailOrHostname.includes("@") ? emailOrHostname.split("@")[1] : emailOrHostname)
		?.trim()
		.toLowerCase();
	if (!host || isApexHostname(host)) return null;
	return host.split(".")[0] || null;
}

/**
 * An Official Holder is an administrator's own personal mailbox. Shared
 * department inboxes are never Official Holders, even when an admin owns them.
 */
export function isOfficialHolder(input: {
	role?: string | null;
	mailboxType?: "personal" | "shared" | null;
}): boolean {
	return input.role === "admin" && (input.mailboxType ?? "personal") === "personal";
}

/**
 * Only Official Holders (admin personal mailboxes on the apex domain) may
 * enable `useAllDomains`. Subdomain and shared mailboxes stay strictly scoped
 * so department addresses like `mail@hr.clipsyncloud.com` never claim `@clipsyncloud.com`.
 */
export function canUseAllDomainsPolicy(input: {
	isOfficialHolder: boolean;
	mailboxType?: "personal" | "shared";
	primaryHostname?: string;
}): boolean {
	if (!input.isOfficialHolder) return false;
	if (input.mailboxType === "shared") return false;
	if (input.primaryHostname && !isApexHostname(input.primaryHostname)) return false;
	return true;
}

/**
 * The value stored for a new or updated mailbox. A client may opt out, but
 * it cannot opt in: the server applies `canUseAllDomainsPolicy` on its own.
 */
export function resolvedUseAllDomains(input: {
	requested?: boolean | null;
	role?: string | null;
	mailboxType?: "personal" | "shared" | null;
	hostname: string;
}): boolean {
	if (input.requested === false) return false;
	return canUseAllDomainsPolicy({
		isOfficialHolder: isOfficialHolder(input),
		mailboxType: input.mailboxType === "shared" ? "shared" : "personal",
		primaryHostname: input.hostname,
	});
}

/**
 * Enforces the company domain policy:
 * - Only Official Holders (role === "admin", personal accounts/mailboxes) may use the apex domain (`name@clipsyncloud.com`).
 * - Regular staff profiles and shared/department inboxes must use a department subdomain (`mail@hr.clipsyncloud.com`, `alex@support.clipsyncloud.com`, etc.).
 */
export function getApexPolicyError(input: {
	hostname: string;
	isOfficialHolder: boolean;
	mailboxType?: "personal" | "shared";
}): string | null {
	if (!isApexHostname(input.hostname)) return null;
	if (input.mailboxType === "shared") {
		return `Shared department inboxes cannot use the apex domain @${input.hostname}. Use a department subdomain such as mail@hr.${input.hostname} or mail@support.${input.hostname}.`;
	}
	if (!input.isOfficialHolder) {
		return `Only Official Holders (Admins) can have @${input.hostname}. Create this account on a department subdomain such as mail@hr.${input.hostname} or alex@support.${input.hostname}.`;
	}
	return null;
}
