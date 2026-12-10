/** Stored name left by upstream Mailflare before this install is branded. */
export const STOCK_APP_NAME = "Mailflare";

/** The product people see in ClipSync's webmail and in the desktop client. */
export const PRODUCT_NAME = "Flectar Mail";

export const COMPANY_NAME = "ClipSync";

/**
 * Show Flectar Mail when the installation is still on the upstream default.
 * A name saved in Admin → Branding is kept as written.
 */
export function presentAppName(appName: string | null | undefined): string {
	const trimmed = appName?.trim() ?? "";
	if (!trimmed || trimmed === STOCK_APP_NAME) return PRODUCT_NAME;
	return trimmed;
}
