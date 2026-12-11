import { getDomain } from "tldts";
export {
	COMPANY_HR_SUBDOMAIN,
	COMPANY_MAIL_URL,
	COMPANY_NAME,
	COMPANY_PERMITTED_DOMAINS,
	COMPANY_PRIMARY_DOMAIN,
	COMPANY_PRODUCT_NAME,
	COMPANY_SHORT_NAME,
	COMPANY_WEBSITE_URL,
	getCompanyDomainLockError,
	getCompanyEmailSignInError,
	getCompanyPrimaryDomain,
	isCompanyEmailAddress,
	isPermittedCompanyDomain,
} from "./company-config";

/** Only `hr.<domain>` is kept as a department subdomain; all other departments use `name.<department>@<domain>`. */
export const ALLOWED_DEPARTMENT_SUBDOMAINS = ["hr"] as const;

export const DEPARTMENT_PRESET_SLUGS = [
	"support",
	"billing",
	"dev",
	"sales",
	"security",
	"info",
	"staff",
] as const;

/**
 * Returns true when `hostname` is an apex / registrable domain (e.g. `clipsyncloud.com`)
 * and false when it is a subdomain (e.g. `hr.clipsyncloud.com`).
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

/** Returns true when `hostname` is the single allowed HR subdomain (e.g. `hr.clipsyncloud.com`). */
export function isHrSubdomainHostname(hostname: string): boolean {
	const label = getDepartmentSubdomainLabel(hostname);
	return label === "hr";
}

/** Returns true when `hostname` is either the apex domain or the `hr.<domain>` subdomain. */
export function isAllowedCompanyHostname(hostname: string): boolean {
	return isApexHostname(hostname) || isHrSubdomainHostname(hostname);
}

/**
 * Returns true when a local part uses the `name.department` format
 * (e.g. `alex.support`, `mir.billing`, `john.dev`).
 */
export function hasDepartmentSuffix(localPart: string): boolean {
	const clean = localPart.trim().toLowerCase();
	return /^[a-z0-9_-]+\.[a-z0-9-]+$/.test(clean);
}

/** Extracts the department segment from `name.department` (or `name.department@domain`). */
export function getDepartmentSuffix(emailOrLocalPart: string): string | null {
	const local = (emailOrLocalPart.includes("@") ? emailOrLocalPart.split("@")[0] : emailOrLocalPart)
		?.trim()
		.toLowerCase();
	if (!local || !hasDepartmentSuffix(local)) return null;
	return local.slice(local.lastIndexOf(".") + 1) || null;
}

/**
 * Returns the department tag for display badges:
 * - `mail@hr.clipsyncloud.com` -> `"hr"`
 * - `alex.support@clipsyncloud.com` -> `"support"`
 * - `michael@clipsyncloud.com` -> `null` (Official Holder)
 */
export function getDepartmentBadgeLabel(email: string): { kind: "subdomain" | "department"; label: string } | null {
	const sub = getDepartmentSubdomainLabel(email);
	if (sub) return { kind: "subdomain", label: `${sub}.` };
	const suffix = getDepartmentSuffix(email);
	if (suffix) return { kind: "department", label: suffix };
	return null;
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
 * Returns true when an account's address is a plain Official Holder apex address
 * (e.g. `michael@clipsyncloud.com`, not `alex.support@clipsyncloud.com` or `mail@hr.clipsyncloud.com`).
 */
export function isOfficialHolderApexAddress(input: { email: string; role?: string | null }): boolean {
	if (input.role !== "admin" || !isApexEmail(input.email)) return false;
	const local = input.email.split("@")[0] ?? "";
	return !hasDepartmentSuffix(local);
}

/**
 * Only Official Holders (admin personal mailboxes on the apex domain) may
 * enable `useAllDomains`. Subdomain, department-qualified, and shared mailboxes
 * stay strictly scoped to their own address/domain.
 */
export function canUseAllDomainsPolicy(input: {
	isOfficialHolder: boolean;
	mailboxType?: "personal" | "shared";
	primaryHostname?: string;
	localPart?: string;
}): boolean {
	if (!input.isOfficialHolder) return false;
	if (input.mailboxType === "shared") return false;
	if (input.primaryHostname && !isApexHostname(input.primaryHostname)) return false;
	if (input.localPart && hasDepartmentSuffix(input.localPart)) return false;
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
	localPart?: string;
}): boolean {
	if (input.requested === false) return false;
	return canUseAllDomainsPolicy({
		isOfficialHolder: isOfficialHolder(input),
		mailboxType: input.mailboxType === "shared" ? "shared" : "personal",
		primaryHostname: input.hostname,
		localPart: input.localPart,
	});
}

/**
 * Enforces the company email addressing policy:
 * - Official Holders (admin personal accounts/mailboxes): plain `name@clipsyncloud.com` on the apex domain.
 * - HR (the ONLY department subdomain): `mail@hr.clipsyncloud.com` / `name@hr.clipsyncloud.com`.
 * - All other departments:
 *   - Staff profiles: `name.department@clipsyncloud.com` (e.g. `alex.support@clipsyncloud.com`, `mir.billing@clipsyncloud.com`).
 *   - Shared department inboxes: `support@clipsyncloud.com`, `billing@clipsyncloud.com`, etc. (on the apex domain, `useAllDomains = false`).
 * - Any other subdomain (e.g. `billing.clipsyncloud.com`, `support.clipsyncloud.com`) is rejected.
 */
export function getApexPolicyError(input: {
	hostname: string;
	isOfficialHolder: boolean;
	mailboxType?: "personal" | "shared";
	localPart?: string | null;
}): string | null {
	const cleanHost = input.hostname.trim().toLowerCase().replace(/\.+$/, "");
	const cleanLocal = (input.localPart ?? "").trim().toLowerCase();

	if (!isApexHostname(cleanHost)) {
		if (isHrSubdomainHostname(cleanHost)) return null;
		const apex = getDomain(cleanHost) ?? cleanHost;
		return `Only the hr subdomain (hr.${apex}) is allowed. Use name.department@${apex} (e.g. alex.support@${apex}) instead.`;
	}

	if (input.mailboxType === "shared") {
		if (cleanLocal === "hr" || cleanLocal.endsWith(".hr")) {
			return `HR department inboxes must use the hr subdomain (e.g. mail@hr.${cleanHost}).`;
		}
		return null;
	}

	if (input.isOfficialHolder) {
		return null;
	}

	if (cleanLocal && hasDepartmentSuffix(cleanLocal)) {
		const dept = getDepartmentSuffix(cleanLocal);
		if (dept === "hr") {
			const person = cleanLocal.slice(0, cleanLocal.lastIndexOf(".")) || "mail";
			return `HR staff accounts must use the hr subdomain (e.g. ${person}@hr.${cleanHost}).`;
		}
		return null;
	}

	return `Only Official Holders (Admins) can have plain name@${cleanHost}. Regular staff must use name.department@${cleanHost} (e.g. alex.support@${cleanHost}) or hr.${cleanHost} for HR.`;
}
