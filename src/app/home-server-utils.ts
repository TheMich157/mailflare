import type { Metadata } from "next";
import { cache } from "react";
import { getBranding } from "@/lib/branding/service";
import type { Branding } from "@/lib/branding/types";
import { getEnv } from "@/lib/cloudflare";
import { DEFAULT_BRANDING } from "@/components/branding-provider-utils";

export const getHomeBranding = cache(async () => {
	try {
		return await getBranding(getEnv());
	} catch {
		return DEFAULT_BRANDING;
	}
});

function resolveMetadataBase(): URL | undefined {
	const raw = process.env.APP_URL?.trim();
	if (!raw) return undefined;
	try {
		return new URL(raw);
	} catch {
		return undefined;
	}
}

export function buildShareMetadata(
	branding: Branding,
	overrides?: { title?: string; description?: string },
): Pick<Metadata, "metadataBase" | "title" | "description" | "openGraph" | "twitter"> {
	const shareTitle = branding.shareTitle || branding.appName;
	const shareDescription = overrides?.description ?? branding.shareDescription;
	const iconUrl = branding.hasCustomIcon ? "/api/branding/icon" : "/icon-512.png";
	const metadataBase = resolveMetadataBase();

	return {
		...(metadataBase ? { metadataBase } : {}),
		title: overrides?.title ?? shareTitle,
		description: shareDescription,
		openGraph: {
			type: "website",
			siteName: branding.shareSiteName,
			title: shareTitle,
			description: shareDescription,
			images: [{ url: iconUrl, alt: shareTitle }],
		},
		twitter: {
			card: "summary",
			title: shareTitle,
			description: shareDescription,
			images: [iconUrl],
		},
	};
}
