import type { ResendAuthentication } from "@/lib/email/resend-api-types";
import type { ProviderVerdicts } from "@/lib/spam/types";

/**
 * SPF, DKIM and DMARC from Resend's received-email object. Statuses that are
 * not a single word are dropped so a crafted field cannot become a header.
 */
export function verdictsFromResendAuthentication(authentication: ResendAuthentication | null | undefined): ProviderVerdicts | undefined {
	if (!authentication) return undefined;
	const verdicts: ProviderVerdicts = {};
	for (const method of ["spf", "dkim", "dmarc"] as const) {
		const status = authentication[method]?.status?.trim() ?? "";
		if (/^[a-z]+$/i.test(status)) verdicts[method] = status.toUpperCase();
	}
	return verdicts.spf || verdicts.dkim || verdicts.dmarc ? verdicts : undefined;
}
