import type { ResendAuthentication } from "@/lib/email/resend-api-types";
import type { ProviderVerdicts } from "@/lib/spam/types";

/** No API verdict. Spam analysis treats these as present, so raw headers are not consulted, and none of them is a pass. */
export const UNVERIFIED_RESEND_VERDICTS: ProviderVerdicts = { spf: "none", dkim: "none", dmarc: "none" };

/**
 * SPF, DKIM and DMARC from Resend's received-email object. Statuses that are
 * not a single word are dropped so a crafted field cannot become a header.
 * A missing or empty authentication object is unverified: callers must not
 * fall back to Authentication-Results lines inside the raw message.
 */
export function verdictsFromResendAuthentication(authentication: ResendAuthentication | null | undefined): ProviderVerdicts {
	if (!authentication) return { ...UNVERIFIED_RESEND_VERDICTS };
	const verdicts: ProviderVerdicts = {};
	for (const method of ["spf", "dkim", "dmarc"] as const) {
		const status = authentication[method]?.status?.trim() ?? "";
		if (/^[a-z]+$/i.test(status)) verdicts[method] = status.toUpperCase();
	}
	return verdicts.spf || verdicts.dkim || verdicts.dmarc ? verdicts : { ...UNVERIFIED_RESEND_VERDICTS };
}
