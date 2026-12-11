import { COMPANY_NAME as CANONICAL_COMPANY_NAME, COMPANY_PRODUCT_NAME } from "@/lib/company/company-config";

/** Stored names left by upstream defaults before this install is branded. */
export const STOCK_APP_NAME = "Mailflare";
const LEGACY_STOCK_NAMES = new Set(["Mailflare", "Flectar Mail"]);

/** The product people see in ClipSync's webmail and in the desktop client. */
export const PRODUCT_NAME = COMPANY_PRODUCT_NAME;

export const COMPANY_NAME = CANONICAL_COMPANY_NAME;

/**
 * Show ClipSync Mail when the installation is still on an upstream default.
 * A custom name saved in Admin → Branding is kept as written.
 */
export function presentAppName(appName: string | null | undefined): string {
	const trimmed = appName?.trim() ?? "";
	if (!trimmed || LEGACY_STOCK_NAMES.has(trimmed)) return PRODUCT_NAME;
	return trimmed;
}
