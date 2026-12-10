import type { Branding } from "@/lib/branding/types";
import { PRODUCT_NAME } from "@/lib/branding/product-name";

export const DEFAULT_BRANDING: Branding = {
	appName: PRODUCT_NAME,
	hasCustomIcon: false,
	canCustomizeBranding: true,
	shareSiteName: "ClipSync Cloud",
	shareTitle: "ClipSync Cloud Mail",
	shareDescription: "Private company webmail & team inbox for ClipSync Cloud.",
};

export async function fetchBranding(): Promise<Branding> {
	const response = await fetch("/api/branding", { cache: "no-store" });
	if (!response.ok) return DEFAULT_BRANDING;
	return (await response.json()) as Branding;
}
