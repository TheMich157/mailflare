import type { MetadataRoute } from "next";
import { getHomeBranding } from "./home-server-utils";

export const dynamic = "force-dynamic";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
	const branding = await getHomeBranding();
	const name = branding.shareTitle || branding.appName || "ClipSync Cloud Mail";
	const shortName = branding.appName || name;
	return {
		name,
		short_name: shortName,
		description: branding.shareDescription || "Private company webmail & team inbox for ClipSync Cloud.",
		id: "/",
		scope: "/",
		start_url: "/inbox",
		display: "standalone",
		categories: ["productivity", "communication"],
		background_color: "#0f1117",
		theme_color: "#2563eb",
		icons: [
			{ src: "/icon-192.png", sizes: "192x192", type: "image/png" },
			{ src: "/icon-512.png", sizes: "512x512", type: "image/png" },
			{ src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
		],
	};
}
