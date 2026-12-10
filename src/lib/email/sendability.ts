import { getEmailAddress } from "@/lib/email/address";
import { getOutboundProviderConfig, getResendKeyStatus } from "@/lib/email/outbound-provider";
import { findResendDomain, resendClient } from "@/lib/email/resend-api";
import { getSesIdentity } from "@/lib/aws/ses";

export type SendabilityFacts = {
	hostname: string;
	provider: "cloudflare" | "resend" | "ses";
	/** Resend's domain status, or null when Resend could not be asked. */
	resendStatus: string | null;
	/** Whether SES will accept mail for the domain, or null when SES could not be asked. */
	sesVerified: boolean | null;
};

/**
 * The reason a send must be refused before it is queued, or null when the
 * provider may be tried. A status we could not look up does not block the send:
 * the provider's own error is stored on the message if delivery then fails.
 */
export function sendabilityError(facts: SendabilityFacts): string | null {
	if (facts.provider === "resend" && facts.resendStatus && facts.resendStatus !== "verified") {
		return `Resend: The ${facts.hostname} domain is not verified`;
	}
	if (facts.provider === "ses" && facts.sesVerified === false) {
		return `Amazon SES: The ${facts.hostname} domain is not verified`;
	}
	return null;
}

/**
 * Refuses a send whose domain the configured provider will not accept.
 * Called before a message row is created, so the composer keeps the draft and
 * can show this error instead of reporting success.
 */
export async function assertOutboundSendable(env: CloudflareEnv, from: string): Promise<void> {
	const config = await getOutboundProviderConfig(env, from);
	const hostname = getEmailAddress(from).split("@")[1]?.toLowerCase();
	if (!hostname) return;
	const facts: SendabilityFacts = { hostname, provider: config.provider, resendStatus: null, sesVerified: null };
	if (config.provider === "resend") facts.resendStatus = await resendSendingStatus(env, hostname);
	if (config.provider === "ses") facts.sesVerified = (await getSesIdentity(config.config, hostname)).verified;
	const error = sendabilityError(facts);
	if (error) throw new Error(error);
}

/** Same answer as the Domains page: "verified", another status, or null when the key cannot ask. */
async function resendSendingStatus(env: CloudflareEnv, hostname: string): Promise<string | null> {
	const { apiKey } = await getResendKeyStatus(env);
	if (!apiKey) return null;
	try {
		const domain = await findResendDomain(resendClient(env, apiKey), hostname);
		return !domain || domain.capabilities?.sending === "disabled" ? "not_registered" : domain.status;
	} catch {
		return null;
	}
}
