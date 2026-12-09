import { getServerTranslator } from "@/lib/i18n/server";
import { AppPasswordsSettings } from "@/components/settings/app-passwords-settings";

export default async function EmailAppsSettingsPage() {
	const t = await getServerTranslator();
	return <div className="space-y-8 py-4">
		<section className="space-y-4">
			<div>
				<h1 className="text-xl font-semibold text-neutral-900">{t("settingsPage.appPasswords.title")}</h1>
				<p className="mt-1 text-sm text-neutral-500">{t("settingsPage.appPasswords.description")}</p>
			</div>
			<div className="rounded-2xl border border-blue-200/80 bg-gradient-to-r from-blue-50/90 to-indigo-50/70 p-5 dark:border-blue-500/25 dark:from-blue-950/35 dark:to-indigo-950/25">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<div className="space-y-1">
						<div className="flex items-center gap-2">
							<span className="inline-flex items-center rounded-full bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">Flectar Mail</span>
							<h2 className="text-sm font-semibold text-neutral-900">Native Desktop Client (~20 MB idle RAM)</h2>
						</div>
						<p className="text-xs text-neutral-600">Create a JMAP app password below, then choose <strong>Mailflare / Company Mail (JMAP)</strong> in Flectar Mail and sign in with your email and app password.</p>
					</div>
					<a href="https://github.com/TheMich157/mailflare/actions/workflows/build-desktop.yml" target="_blank" rel="noreferrer" className="inline-flex h-8 shrink-0 items-center rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700">Download Flectar Mail</a>
				</div>
			</div>
			<div className="space-y-4 rounded-3xl bg-white p-6">
				<AppPasswordsSettings />
			</div>
		</section>
	</div>;
}
