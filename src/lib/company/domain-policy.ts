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
 * Whether a newly created mailbox may claim the same local part on the
 * admin's other domains. Shared inboxes and department subdomains stay on
 * the domain they were created for, including when the mailboxes dialog
 * omits `companyPolicy`. A personal mailbox on an apex domain keeps the
 * historical default unless the company admin page asked for the policy.
 */
export function initialUseAllDomains(input: {
	companyPolicy: boolean;
	isOfficialHolder: boolean;
	mailboxType?: "personal" | "shared";
	hostname: string;
}): boolean {
	if (input.mailboxType === "shared" || !isApexHostname(input.hostname)) return false;
	if (!input.companyPolicy) return true;
	return canUseAllDomainsPolicy({
		isOfficialHolder: input.isOfficialHolder,
		mailboxType: input.mailboxType,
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
