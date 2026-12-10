import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getEmailAddress, getEmailAddressList } from "@/lib/email/address";
import { getResendClient } from "@/lib/email/outbound-provider";
import { intakeProviderMail } from "@/lib/email/provider-intake";
import { verdictsFromResendAuthentication } from "@/lib/email/resend-authentication";
import { getReceivedEmail } from "@/lib/email/resend-api";
import { downloadResendRaw, ResendRawError } from "@/lib/email/resend-raw";
import { claimSvixDelivery, releaseSvixDelivery, verifySvixSignature } from "@/lib/email/svix";
import { getResendWebhookSecret } from "@/lib/domains/resend-receiving";
import { RequestBodyTooLargeError } from "@/lib/http/errors";
import { readRawBody } from "@/lib/http/request";

export const dynamic = "force-dynamic";

type ReceivedEvent = { type?: string; data?: { email_id?: string; id?: string } };

/**
 * Resend's `email.received` webhook. The event only names the message, so fetch
 * it, download the raw MIME and run it through the normal intake. Authenticated
 * by the Svix signature of the secret Resend returned when the webhook was created.
 */
export async function POST(request: Request) {
	const env = getEnv();
	const secret = await getResendWebhookSecret(env);
	if (!secret) return NextResponse.json({ error: "Resend receiving is not set up" }, { status: 503 });
	// The webhook event only names the message; cap the body before the signature is checked.
	let body: string;
	try {
		body = new TextDecoder().decode(await readRawBody(request, 256 * 1024));
	} catch (error) {
		if (error instanceof RequestBodyTooLargeError) return NextResponse.json({ error: "Request body is too large" }, { status: 413 });
		throw error;
	}
	const svixId = request.headers.get("svix-id");
	const valid = await verifySvixSignature(secret, {
		id: svixId,
		timestamp: request.headers.get("svix-timestamp"),
		signature: request.headers.get("svix-signature"),
	}, body);
	if (!valid || !svixId) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

	let event: ReceivedEvent;
	try { event = JSON.parse(body) as ReceivedEvent; } catch { return NextResponse.json({ error: "Invalid body" }, { status: 400 }); }
	if (event.type !== "email.received") return NextResponse.json({ ignored: true });
	const emailId = event.data?.email_id ?? event.data?.id;
	if (!emailId) return NextResponse.json({ error: "Missing email id" }, { status: 400 });

	const claimed = await claimSvixDelivery(env.BUCKET, svixId);
	if (!claimed) return NextResponse.json({ ignored: "Already processed" });
	const abandon = async () => { await releaseSvixDelivery(env.BUCKET, svixId).catch(() => undefined); };

	try {
		const client = await getResendClient(env);
		const email = await getReceivedEmail(client, emailId);
		const download = email.raw?.download_url;
		if (!download) {
			await abandon();
			return NextResponse.json({ error: "Resend did not provide the raw message" }, { status: 502 });
		}
		let raw: ArrayBuffer;
		try {
			raw = await downloadResendRaw(download);
		} catch (error) {
			await abandon();
			if (error instanceof ResendRawError) return NextResponse.json({ error: "Could not download the raw message" }, { status: 502 });
			throw error;
		}

		const recipients = [...(email.to ?? []), ...(email.cc ?? []), ...(email.bcc ?? [])].flatMap((value) => getEmailAddressList(value));
		const result = await intakeProviderMail(env, {
			from: getEmailAddress(email.from),
			recipients,
			raw,
			verdicts: verdictsFromResendAuthentication(email.authentication),
		});
		return NextResponse.json(result);
	} catch (error) {
		await abandon();
		throw error;
	}
}
