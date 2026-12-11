"use client";

import Link from "next/link";
import { Bot, Globe2, KeyRound, Mail, Palette, ShieldCheck, Users } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import type { TranslationKey } from "@/lib/i18n/types";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useCurrentUser } from "@/hooks/use-current-user";
import { COMPANY_HR_SUBDOMAIN, COMPANY_MAIL_URL, COMPANY_NAME, COMPANY_PRIMARY_DOMAIN } from "@/lib/company/company-config";

type AdminSection = {
	href: string;
	titleKey: TranslationKey;
	descriptionKey: TranslationKey;
	icon: typeof Bot;
	permission?: "primary" | "domains" | "users";
};

const sections: AdminSection[] = [
	{
		href: "/agent",
		titleKey: "admin.nav.agent",
		descriptionKey: "admin.section.agent",
		icon: Bot,
		permission: "primary",
	},
	{
		href: "/mailboxes",
		titleKey: "admin.nav.mailboxes",
		descriptionKey: "admin.section.mailboxes",
		icon: Mail,
	},
	{
		href: "/domains",
		titleKey: "admin.nav.domains",
		descriptionKey: "admin.section.domains",
		icon: Globe2,
		permission: "domains",
	},
	{
		href: "/branding",
		titleKey: "admin.nav.branding",
		descriptionKey: "admin.section.branding",
		icon: Palette,
		permission: "primary",
	},
	{
		href: "/accounts",
		titleKey: "admin.nav.accounts",
		descriptionKey: "admin.section.accounts",
		icon: Users,
	},
	{
		href: "/api-keys",
		titleKey: "admin.section.apiKeysTitle",
		descriptionKey: "admin.section.apiKeys",
		icon: KeyRound,
		permission: "primary",
	},
	// {
	// 	href: "/webhooks",
	// 	title: "Webhooks",
	// 	description: "Send mail events to external systems.",
	// 	icon: Webhook,
	// },
	// {
	// 	href: "/settings/account",
	// 	title: "Account",
	// 	description: "View personal account and platform configuration.",
	// 	icon: Settings,
	// },
];

export default function AdminSettingsPage() {
	const { t } = useLanguage();
	const user = useCurrentUser();

	function canSee(section: AdminSection): boolean {
		if (!section.permission) return true;
		if (!user) return false;
		if (section.permission === "primary") return user.isPrimaryAdmin;
		if (section.permission === "domains") return user.isPrimaryAdmin || user.canManageDomains;
		return user.isPrimaryAdmin || user.canManageUsers;
	}

	return (
		<div>
			<div className="mb-8">
				<h1 className="text-2xl md:text-3xl font-medium text-neutral-900">{t("admin.title")}</h1>
				<p className="mt-2 text-sm text-neutral-500">
					{t("admin.description")}
				</p>
			</div>
			<div className="grid lg:grid-cols-2 gap-4">
				{sections.filter(canSee).map((section) => {
					const Icon = section.icon;

					return (
						<Link key={section.href} href={section.href}>
							<Card className="h-full rounded-3xl border-0 bg-white p-6 transition-colors hover:bg-blue-50/60">
								<CardHeader className="flex-row items-center gap-4 space-y-0 py-0">
									<div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-blue-700">
										<Icon className="h-5 w-5" />
									</div>
									<h2 className="text-base font-semibold leading-none">{t(section.titleKey)}</h2>
								</CardHeader>
								<CardContent className="pt-4">
									<p className="text-sm text-neutral-500">
										{section.href === "/accounts"
											? "Manage ClipSync staff profiles, department inboxes (mail@hr., support@), roles, Discord links, and desktop access."
											: t(section.descriptionKey)}
									</p>
								</CardContent>
							</Card>
						</Link>
					);
				})}
			</div>
			{user?.isPrimaryAdmin && (
				<div className="mt-8">
					<Card className="rounded-3xl border-0 bg-white p-6">
						<CardHeader className="flex-row items-center gap-4 space-y-0 py-0">
							<div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-blue-700">
								<ShieldCheck className="h-5 w-5" />
							</div>
							<div>
								<h2 className="text-base font-semibold leading-none">{COMPANY_NAME} Private Mail Workspace</h2>
								<p className="mt-1 text-sm text-neutral-500">
									Locked exclusively to {COMPANY_PRIMARY_DOMAIN} and {COMPANY_HR_SUBDOMAIN}.
								</p>
							</div>
						</CardHeader>
						<CardContent className="pt-5">
							<dl className="grid gap-3 text-sm sm:grid-cols-2">
								<div className="rounded-2xl bg-neutral-50 px-4 py-3">
									<dt className="text-xs font-medium text-neutral-500">Permitted Domains</dt>
									<dd className="mt-1 font-mono text-xs text-neutral-900">{COMPANY_PRIMARY_DOMAIN}, {COMPANY_HR_SUBDOMAIN}</dd>
								</div>
								<div className="rounded-2xl bg-neutral-50 px-4 py-3">
									<dt className="text-xs font-medium text-neutral-500">Desktop & Drive Endpoint</dt>
									<dd className="mt-1 font-mono text-xs text-neutral-900">{COMPANY_MAIL_URL}</dd>
								</div>
							</dl>
						</CardContent>
					</Card>
				</div>
			)}
		</div>
	);
}
