import { authFetch } from "@/lib/auth/client";
import type { BrandingFormResponse } from "./types";

export const BRANDING_ICON_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";

export async function saveBranding(
	appName: string,
	icon: File | null,
	share?: { shareSiteName?: string; shareTitle?: string; shareDescription?: string },
): Promise<BrandingFormResponse> {
	const form = new FormData();
	form.set("appName", appName);
	if (share?.shareSiteName !== undefined) form.set("shareSiteName", share.shareSiteName);
	if (share?.shareTitle !== undefined) form.set("shareTitle", share.shareTitle);
	if (share?.shareDescription !== undefined) form.set("shareDescription", share.shareDescription);
	if (icon) form.set("icon", icon, icon.name);
	const response = await authFetch("/api/branding", { method: "PUT", body: form });
	const data = (await response.json()) as BrandingFormResponse;
	if (!response.ok) throw new Error(data.error ?? "Unable to save branding");
	return data;
}
