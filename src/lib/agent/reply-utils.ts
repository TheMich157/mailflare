import { normalizeEmailAddress } from "@/lib/email/address";
import { registrableDomain } from "@/lib/spam/domain-utils";

export function dmarcSignal(signals: string | null | undefined): "pass" | "fail" | "unknown" {
	if (!signals) return "unknown";
	try {
		const parsed = JSON.parse(signals) as unknown;
		if (!Array.isArray(parsed)) return "unknown";
		const ids = new Set(parsed.flatMap((item) => {
			if (!item || typeof item !== "object" || !("id" in item)) return [];
			return typeof item.id === "string" ? [item.id] : [];
		}));
		if (ids.has("dmarc_failed")) return "fail";
		if (ids.has("dmarc_passed")) return "pass";
		return "unknown";
	} catch {
		return "unknown";
	}
}

function hostOf(address: string): string {
	return address.slice(address.lastIndexOf("@") + 1);
}

/** Reply-To is usable only when it shares the From domain and that domain passed DMARC. */
export function selectAutoReplyRecipient(input: { from: string; replyTo?: string | null; dmarcPassed: boolean }): string {
	const from = normalizeEmailAddress(input.from);
	const replyTo = input.replyTo ? normalizeEmailAddress(input.replyTo) : "";
	if (!from.includes("@")) return from;
	if (!replyTo || replyTo === from || !input.dmarcPassed) return from;
	if (registrableDomain(hostOf(from)) !== registrableDomain(hostOf(replyTo))) return from;
	return replyTo;
}
