"use client";

import { useLanguage } from "@/components/language-provider";
import { ComposeForm } from "@/components/compose/compose-form";

export default function ComposePage() {
	const { t } = useLanguage();
	return (
		<div className="flex h-full min-h-0 flex-col overflow-hidden p-4 md:p-6">
			<div className="mb-4 shrink-0">
				<h1 className="text-2xl font-normal text-neutral-900">{t("compose.pageTitle")}</h1>
				<p className="mt-1 text-sm text-neutral-500">{t("compose.pageDescription")}</p>
			</div>
			<ComposeForm mode="page" />
		</div>
	);
}
