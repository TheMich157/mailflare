import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { appSettings } from "@/db/schema";
import type { Branding } from "./types";
import { presentAppName } from "./product-name";
import { getLicenseEntitlements } from "@/lib/licenses/service";

export const APP_SETTINGS_ID = "default";
export const SHARE_META_SETTINGS_ID = "share_metadata_v1";
export const DEFAULT_APP_NAME = "ClipSync Mail";
export const DEFAULT_SHARE_SITE_NAME = "ClipSync Cloud";
export const DEFAULT_SHARE_TITLE = "ClipSync Cloud Mail";
export const DEFAULT_SHARE_DESCRIPTION = "Private company webmail, drive, and team inbox for ClipSync Cloud.";
export const BRANDING_ICON_KEY = "branding/app-icon";

type StoredShareMeta = {
	shareSiteName?: string;
	shareTitle?: string;
	shareDescription?: string;
};

async function readShareMeta(env: CloudflareEnv): Promise<StoredShareMeta> {
	try {
		const [row] = await getDb(env)
			.select({ raw: appSettings.sesReceiving })
			.from(appSettings)
			.where(eq(appSettings.id, SHARE_META_SETTINGS_ID))
			.limit(1);
		if (!row?.raw) return {};
		const parsed = JSON.parse(row.raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return parsed as StoredShareMeta;
	} catch {
		return {};
	}
}

export async function getBranding(env: CloudflareEnv): Promise<Branding> {
	const entitlements = await getLicenseEntitlements(env);
	const shareMeta = await readShareMeta(env);
	const shareDefaults = {
		shareSiteName: shareMeta.shareSiteName?.trim() || DEFAULT_SHARE_SITE_NAME,
		shareTitle: shareMeta.shareTitle?.trim() || DEFAULT_SHARE_TITLE,
		shareDescription: shareMeta.shareDescription?.trim() || DEFAULT_SHARE_DESCRIPTION,
	};

	if (!entitlements.canCustomizeBranding) {
		return {
			appName: presentAppName(DEFAULT_APP_NAME),
			hasCustomIcon: false,
			canCustomizeBranding: false,
			...shareDefaults,
		};
	}

	try {
		const [settings] = await getDb(env)
			.select()
			.from(appSettings)
			.where(eq(appSettings.id, APP_SETTINGS_ID))
			.limit(1);
		return {
			appName: presentAppName(settings?.appName || DEFAULT_APP_NAME),
			hasCustomIcon: !!settings?.iconKey,
			canCustomizeBranding: true,
			...shareDefaults,
		};
	} catch {
		return {
			appName: presentAppName(DEFAULT_APP_NAME),
			hasCustomIcon: false,
			canCustomizeBranding: true,
			...shareDefaults,
		};
	}
}

export async function updateBranding(
	env: CloudflareEnv,
	input: {
		appName: string;
		icon?: File | null;
		shareSiteName?: string;
		shareTitle?: string;
		shareDescription?: string;
	},
): Promise<Branding> {
	if (!(await getLicenseEntitlements(env)).canCustomizeBranding) {
		throw new Error("A Pro or Team license is required to customize branding");
	}
	let iconKey: string | undefined;
	if (input.icon) {
		iconKey = BRANDING_ICON_KEY;
		await env.BUCKET.put(iconKey, await input.icon.arrayBuffer(), {
			httpMetadata: { contentType: input.icon.type },
		});
	}

	const now = new Date();
	await getDb(env)
		.insert(appSettings)
		.values({
			id: APP_SETTINGS_ID,
			appName: input.appName,
			iconKey: iconKey ?? null,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: appSettings.id,
			set: {
				appName: input.appName,
				...(iconKey ? { iconKey } : {}),
				updatedAt: now,
			},
		});

	if (
		input.shareSiteName !== undefined ||
		input.shareTitle !== undefined ||
		input.shareDescription !== undefined
	) {
		const current = await readShareMeta(env);
		const next: StoredShareMeta = {
			shareSiteName: (input.shareSiteName ?? current.shareSiteName ?? "").trim().slice(0, 80),
			shareTitle: (input.shareTitle ?? current.shareTitle ?? "").trim().slice(0, 100),
			shareDescription: (input.shareDescription ?? current.shareDescription ?? "").trim().slice(0, 240),
		};
		const serialized = JSON.stringify(next);
		await getDb(env)
			.insert(appSettings)
			.values({
				id: SHARE_META_SETTINGS_ID,
				appName: "Share Metadata",
				sesReceiving: serialized,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: appSettings.id,
				set: { sesReceiving: serialized, updatedAt: now },
			});
	}

	return getBranding(env);
}
