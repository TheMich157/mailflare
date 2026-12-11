/**
 * Single source of truth for ClipSync Cloud's company-only mail workspace.
 * This server only manages and authenticates ClipSync Cloud company domains
 * (`clipsyncloud.com` and `hr.clipsyncloud.com`).
 */

export const COMPANY_NAME = "ClipSync Cloud";
export const COMPANY_SHORT_NAME = "ClipSync";
export const COMPANY_PRODUCT_NAME = "ClipSync Mail";
export const COMPANY_PRIMARY_DOMAIN = "clipsyncloud.com";
export const COMPANY_HR_SUBDOMAIN = `hr.${COMPANY_PRIMARY_DOMAIN}`;
export const COMPANY_MAIL_URL = `https://mail.${COMPANY_PRIMARY_DOMAIN}`;
export const COMPANY_WEBSITE_URL = `https://${COMPANY_PRIMARY_DOMAIN}`;

export const COMPANY_PERMITTED_DOMAINS = [
	COMPANY_PRIMARY_DOMAIN,
	COMPANY_HR_SUBDOMAIN,
] as const;

function cleanHostname(value: string): string {
	return value.trim().toLowerCase().replace(/\.+$/, "");
}

/**
 * Returns the locked company apex domain (defaults to `clipsyncloud.com`).
 * `COMPANY_PRIMARY_DOMAIN` env may override it if the company ever migrates domains.
 */
export function getCompanyPrimaryDomain(env?: Partial<Record<string, unknown>>): string {
	const raw = env?.COMPANY_PRIMARY_DOMAIN ?? process.env.COMPANY_PRIMARY_DOMAIN;
	if (typeof raw === "string") {
		const cleaned = cleanHostname(raw);
		if (cleaned) return cleaned;
	}
	return COMPANY_PRIMARY_DOMAIN;
}

/**
 * Returns true when `hostname` is permitted to be added or provisioned on this
 * company-dedicated server (`clipsyncloud.com` or `hr.clipsyncloud.com`).
 */
export function isPermittedCompanyDomain(hostname: string, env?: Partial<Record<string, unknown>>): boolean {
	const clean = cleanHostname(hostname);
	if (!clean) return false;
	const primary = getCompanyPrimaryDomain(env);
	return clean === primary || clean === `hr.${primary}`;
}

/**
 * Returns true when `email` belongs to the company domain namespace
 * (`@clipsyncloud.com` or `@*.clipsyncloud.com`, such as `@hr.clipsyncloud.com`).
 * Allows existing legacy subdomain accounts to keep signing in while rejecting
 * all external domains.
 */
export function isCompanyEmailAddress(email: string, env?: Partial<Record<string, unknown>>): boolean {
	const trimmed = email.trim().toLowerCase();
	const at = trimmed.lastIndexOf("@");
	if (at <= 0) return false;
	const host = cleanHostname(trimmed.slice(at + 1));
	if (!host) return false;
	const primary = getCompanyPrimaryDomain(env);
	return host === primary || host.endsWith(`.${primary}`);
}

export function getCompanyDomainLockError(hostname: string, env?: Partial<Record<string, unknown>>): string | null {
	if (isPermittedCompanyDomain(hostname, env)) return null;
	const primary = getCompanyPrimaryDomain(env);
	return `This mail workspace is dedicated to ${COMPANY_NAME}. Only ${primary} and hr.${primary} are permitted.`;
}

export function getCompanyEmailSignInError(email: string, env?: Partial<Record<string, unknown>>): string | null {
	if (isCompanyEmailAddress(email, env)) return null;
	const primary = getCompanyPrimaryDomain(env);
	return `Only ${COMPANY_NAME} company accounts (@${primary} or @hr.${primary}) can sign in here.`;
}
