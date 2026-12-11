import { getServerTranslator } from "@/lib/i18n/server";
import { AppPasswordsSettings } from "@/components/settings/app-passwords-settings";
import { COMPANY_MAIL_URL, COMPANY_PRIMARY_DOMAIN } from "@/lib/company/company-config";

export default async function EmailAppsSettingsPage() {
	const t = await getServerTranslator();
	return <div className="space-y-8 py-4">
		<section className="space-y-4">
			<div>
				<h1 className="text-xl font-semibold text-neutral-900">{t("settingsPage.appPasswords.title")}</h1>
				<p className="mt-1 text-sm text-neutral-500">{t("settingsPage.appPasswords.description")}</p>
			</div>
			<div className="rounded-2xl border border-blue-200/80 bg-gradient-to-r from-blue-50/90 to-indigo-50/70 p-5 dark:border-blue-500/25 dark:from-blue-950/35 dark:to-indigo-950/25">
				<div className="space-y-1.5">
					<div className="flex items-center gap-2">
						<span className="inline-flex items-center rounded-full bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">ClipSync Mail Desktop</span>
						<h2 className="text-sm font-semibold text-neutral-900">Mail & Webmail Drive in one native app</h2>
					</div>
					<p className="text-xs text-neutral-600">Sign in to <strong>ClipSync Mail Desktop</strong> with your <strong>@{COMPANY_PRIMARY_DOMAIN}</strong> email and regular webmail password — server (<strong>{COMPANY_MAIL_URL}</strong>) and Webmail Drive storage connect automatically. Create an app password below only if you prefer a dedicated device password or third-party mail client.</p>
				</div>
			</div>
			<div className="space-y-4 rounded-3xl bg-white p-6">
				<AppPasswordsSettings />
			</div>
		</section>
	</div>;
}
