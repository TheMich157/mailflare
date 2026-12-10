import { getEnv } from "@/lib/cloudflare";
import { clientMailSettings, type MailEndpoint } from "@/lib/mail/client-config";
import { getServerTranslator } from "@/lib/i18n/server";

export default async function OutlookSettingsPage() {
	const t = await getServerTranslator();
	const env = getEnv();
	const settings = clientMailSettings({ appUrl: env.APP_URL ?? null });
	const rows: Array<[string, MailEndpoint]> = [
		["IMAP", settings.imap],
		["SMTP", settings.smtp],
	];
	if (settings.smtps) rows.push(["SMTPS", settings.smtps]);
	return (
		<div className="space-y-8 py-4">
			<section className="space-y-4">
				<div>
					<h1 className="text-xl font-semibold text-neutral-900">{t("settingsPage.outlook.title")}</h1>
					<p className="mt-1 text-sm text-neutral-500">{t("settingsPage.outlook.description")}</p>
				</div>
				<div className="space-y-4 rounded-3xl bg-white p-6">
					<p className="text-sm text-neutral-700">{t("settingsPage.outlook.appPassword")}</p>
					<table className="w-full text-sm">
						<tbody>
							{rows.map(([label, endpoint]) => (
								<tr key={label} className="border-t border-neutral-100">
									<th className="py-2 pr-4 text-left font-medium text-neutral-900">{label}</th>
									<td className="py-2 text-neutral-700">{endpoint.host}:{endpoint.port}</td>
									<td className="py-2 text-neutral-500">{endpoint.security === "ssl" ? "SSL/TLS" : "STARTTLS"}</td>
								</tr>
							))}
						</tbody>
					</table>
					<p className="text-sm text-neutral-500">{t("settingsPage.outlook.manual")}</p>
				</div>
			</section>
		</div>
	);
}
