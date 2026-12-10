import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { autodiscoverResponse, readAutoconfigEmail, readAutodiscoverEmail } from "@/lib/mail/autodiscover";

function xml(body: string) {
	return new NextResponse(body, { headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" } });
}

function settings(request: Request, email: string) {
	const env = getEnv();
	const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
	return xml(autodiscoverResponse({ appUrl: env.APP_URL, requestHost: host }, email));
}

/** Outlook POX. GET carries the address in the query; POST carries it in the body. */
export async function GET(request: Request) {
	return settings(request, readAutoconfigEmail(request.url));
}

export async function POST(request: Request) {
	const email = readAutodiscoverEmail(await request.text());
	return settings(request, email);
}
