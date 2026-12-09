"use client";

import { useEffect, useRef, useState } from "react";
import { ImagePlus, Palette } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { useBranding } from "@/components/branding-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmailBrandSettings } from "@/components/admin/email-brand-settings";
import { BRANDING_ICON_ACCEPT, saveBranding } from "./utils";

export default function BrandingPage() {
	const { t } = useLanguage();
	const branding = useBranding();
	const [appName, setAppName] = useState(branding.appName);
	const [shareSiteName, setShareSiteName] = useState(branding.shareSiteName);
	const [shareTitle, setShareTitle] = useState(branding.shareTitle);
	const [shareDescription, setShareDescription] = useState(branding.shareDescription);
	const [icon, setIcon] = useState<File | null>(null);
	const [preview, setPreview] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const previewRef = useRef<string | null>(null);
	const [syncedKey, setSyncedKey] = useState(`${branding.appName}|${branding.shareSiteName}|${branding.shareTitle}|${branding.shareDescription}`);

	// Reset the fields whenever saved branding changes.
	const nextSyncedKey = `${branding.appName}|${branding.shareSiteName}|${branding.shareTitle}|${branding.shareDescription}`;
	if (syncedKey !== nextSyncedKey) {
		setSyncedKey(nextSyncedKey);
		setAppName(branding.appName);
		setShareSiteName(branding.shareSiteName);
		setShareTitle(branding.shareTitle);
		setShareDescription(branding.shareDescription);
	}

	// Free the preview's object URL when leaving the page.
	useEffect(() => () => {
		if (previewRef.current) URL.revokeObjectURL(previewRef.current);
	}, []);

	function pickIcon(file: File | null) {
		setIcon(file);
		setPreviewUrl(file ? URL.createObjectURL(file) : null);
	}

	function setPreviewUrl(url: string | null) {
		if (previewRef.current) URL.revokeObjectURL(previewRef.current);
		previewRef.current = url;
		setPreview(url);
	}

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSaving(true);
		setStatus(null);
		try {
			await saveBranding(appName.trim(), icon, {
				shareSiteName: shareSiteName.trim(),
				shareTitle: shareTitle.trim(),
				shareDescription: shareDescription.trim(),
			});
			await branding.refreshBranding();
			setIcon(null);
			// Drop the preview and the file input's value so the same file can be chosen again.
			setPreviewUrl(null);
			if (inputRef.current) inputRef.current.value = "";
			setStatus(t("branding.updated"));
		} catch (error) {
			setStatus(error instanceof Error ? error.message : t("branding.saveFailed"));
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="space-y-6">
			<div>
				<h1 className="text-2xl md:text-3xl font-medium text-neutral-900">{t("branding.title")}</h1>
				<p className="mt-2 text-sm text-neutral-500">{t("branding.description")}</p>
			</div>
			<Card className="rounded-3xl border-0 bg-white p-6">
				<CardHeader className="py-0">
					<CardTitle className="flex items-center gap-2"><Palette className="h-5 w-5" />{t("branding.identity")}</CardTitle>
					<CardDescription>{t("branding.faviconNote")}</CardDescription>
				</CardHeader>
				<CardContent className="pt-6">
					<form onSubmit={submit} className="space-y-6">
						<div className="space-y-2">
							<Label htmlFor="appName">{t("branding.appName")}</Label>
							<Input id="appName" value={appName} maxLength={60} onChange={(event) => setAppName(event.target.value)} required />
						</div>
						<div className="space-y-2">
							<Label>{t("branding.appIcon")}</Label>
							<Input ref={inputRef} type="file" accept={BRANDING_ICON_ACCEPT} className="hidden" onChange={(event) => pickIcon(event.target.files?.[0] ?? null)} />
							<button type="button" onClick={() => inputRef.current?.click()} className="flex items-center gap-4 rounded-2xl border border-dashed border-neutral-300 p-4 text-left hover:bg-neutral-50">
								<img src={preview ?? branding.iconUrl} alt={t("branding.iconPreview")} className="h-16 w-16 rounded-2xl object-cover" />
								<span className="text-sm text-neutral-600"><ImagePlus className="mb-1 h-5 w-5" />{t("branding.chooseImage")}<br /><span className="text-xs text-neutral-500">{t("branding.maxSize")}</span></span>
							</button>
						</div>
						<div className="space-y-4 border-t border-neutral-100 pt-6">
							<div>
								<h3 className="text-sm font-semibold text-neutral-900">Link Share Preview (Discord, Slack, iMessage)</h3>
								<p className="mt-0.5 text-xs text-neutral-500">Controls the card title, site label, and description shown when someone pastes your webmail link.</p>
							</div>
							<div className="grid gap-4 sm:grid-cols-2">
								<div className="space-y-2">
									<Label htmlFor="shareSiteName">Site Name</Label>
									<Input id="shareSiteName" value={shareSiteName} maxLength={80} placeholder="ClipSync Cloud" onChange={(event) => setShareSiteName(event.target.value)} />
								</div>
								<div className="space-y-2">
									<Label htmlFor="shareTitle">Link Preview Title</Label>
									<Input id="shareTitle" value={shareTitle} maxLength={100} placeholder="ClipSync Cloud Mail" onChange={(event) => setShareTitle(event.target.value)} />
								</div>
							</div>
							<div className="space-y-2">
								<Label htmlFor="shareDescription">Link Preview Description</Label>
								<Input id="shareDescription" value={shareDescription} maxLength={240} placeholder="Private company webmail & team inbox for ClipSync Cloud." onChange={(event) => setShareDescription(event.target.value)} />
							</div>
							<div className="rounded-xl border border-neutral-200 bg-neutral-50/80 p-3.5">
								<p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-neutral-400">Preview</p>
								<div className="flex items-start gap-3 rounded-lg border-l-4 border-blue-600 bg-white p-3 shadow-xs">
									<div className="min-w-0 flex-1 space-y-1">
										<p className="truncate text-xs text-neutral-500">{shareSiteName.trim() || "ClipSync Cloud"}</p>
										<p className="truncate text-sm font-semibold text-blue-600">{shareTitle.trim() || appName.trim() || "ClipSync Cloud Mail"}</p>
										<p className="line-clamp-2 text-xs text-neutral-600">{shareDescription.trim() || "Private company webmail & team inbox for ClipSync Cloud."}</p>
									</div>
									<img src={preview ?? branding.iconUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
								</div>
							</div>
						</div>
						{status && <p role="status" className="text-sm text-neutral-600">{status}</p>}
						<Button type="submit" disabled={saving || !appName.trim()}>{saving ? t("common.saving") : t("branding.save")}</Button>
					</form>
				</CardContent>
			</Card>
			<Card className="rounded-3xl border-0 bg-white p-6">
				<CardHeader className="py-0">
					<CardTitle>{t("branding.email.title")}</CardTitle>
					<CardDescription>{t("branding.email.description")}</CardDescription>
				</CardHeader>
				<CardContent className="pt-6">
					<EmailBrandSettings />
				</CardContent>
			</Card>
		</div>
	);
}
