import type { Metadata } from "next";
import { buildShareMetadata, getHomeBranding } from "@/app/home-server-utils";
import { getServerTranslator } from "@/lib/i18n/server";
import type { TranslationKey } from "@/lib/i18n/types";

export async function authPageMetadata(titleKey: TranslationKey): Promise<Metadata> {
	const t = await getServerTranslator();
	const branding = await getHomeBranding();
	return buildShareMetadata(branding, {
		title: `${t(titleKey)} - ${branding.appName}`,
	});
}
