import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { autoconfigResponse, readAutoconfigEmail } from "@/lib/mail/autodiscover";

/** Thunderbird and other clients that look up `/mail/config-v1.1.xml`. */
export async function GET(request: Request) {
	const env = getEnv();
	const email = readAutoconfigEmail(request.url);
	const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
	const body = autoconfigResponse({ appUrl: env.APP_URL, requestHost: host, email });
	return new NextResponse(body, { headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" } });
}
