import { getDb } from "@/db";
import { getEmailAddressList, normalizeEmailAddress } from "@/lib/email/address";
import { readAuthenticationResultsHeader } from "@/lib/email/provider-trace";
import { readTrustedDmarcResult } from "@/lib/spam/analyzers/authentication";
import { getMailboxDomainAddresses } from "@/lib/mailboxes/domain-addresses";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";
import { dmarcSignal, selectAutoReplyRecipient } from "./reply-utils";
import type { AgentToolContext } from "./types";
import type { messages } from "@/db/schema";

export async function getReplyRecipients(context: AgentToolContext, source: typeof messages.$inferSelect, replyAll: boolean) {
	const from = normalizeEmailAddress(source.fromAddr);
	const replyTo = getEmailAddressList(source.replyTo).at(0) ?? "";
	let dmarc = dmarcSignal(source.spamSignals);
	// A stored pass or fail is the intake verdict. Only when analysis never ran do we read
	// Cloudflare's Authentication-Results from the raw message. A Reply-To header in that
	// message is not a recipient.
	if (dmarc === "unknown" && replyTo && source.rawR2Key) {
		const object = await context.env.BUCKET.get(source.rawR2Key);
		if (object) {
			const result = readTrustedDmarcResult(readAuthenticationResultsHeader(await object.arrayBuffer()));
			if (result) dmarc = result;
		}
	}
	const recipient = selectAutoReplyRecipient({ from, replyTo, dmarcPassed: dmarc === "pass" });
	if (!recipient.includes("@")) throw new Error("Source has no reply address");
	const access = await getMailboxAccessLevel(getDb(context.env), context.user, context.mailboxId);
	if (!access) throw new Error("Mailbox not found");
	const ownAddresses = new Set(await getMailboxDomainAddresses(getDb(context.env), access.mailbox));
	if (ownAddresses.has(recipient)) throw new Error("Cannot draft a reply to this mailbox");
	const cc = replyAll ? [...new Set([...getEmailAddressList(source.toAddr), ...getEmailAddressList(source.ccAddr)])].filter((address) => !ownAddresses.has(address) && address !== recipient).join(", ") : "";
	return { to: recipient, cc };
}
