"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { clearMessageDetailCache } from "@/lib/messages/detail-cache";

/** The provider's reason a message in Sent did not go out, and a way to try again. */
export function FailedSendNotice({ messageId }: { messageId: string }) {
	const { t } = useLanguage();
	const router = useRouter();
	const [reason, setReason] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	useEffect(() => {
		let cancelled = false;
		void authFetch(`/api/messages/${messageId}/send-status`, { cache: "no-store" }).then(async (response) => {
			if (!response.ok || cancelled) return;
			const data = await response.json() as { error?: string | null };
			if (!cancelled && data.error) setReason(data.error);
		}).catch(() => undefined);
		return () => { cancelled = true; };
	}, [messageId]);

	async function retry() {
		if (pending) return;
		setPending(true);
		try {
			const response = await authFetch(`/api/messages/${messageId}/retry-send`, { method: "POST" });
			const data = await response.json().catch(() => ({})) as { error?: string };
			if (!response.ok) {
				setReason(data.error ?? t("compose.error.sendFailed"));
				return;
			}
			clearMessageDetailCache();
			window.dispatchEvent(new Event("mailflare:messages-changed"));
			router.refresh();
		} catch {
			setReason(t("compose.error.sendFailed"));
		} finally {
			setPending(false);
		}
	}

	return (
		<div role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900 sm:ml-[78px]">
			<p className="font-medium">{t("compose.error.sendFailed")}</p>
			{reason && <p className="mt-1 whitespace-pre-wrap break-words">{reason}</p>}
			<button
				type="button"
				onClick={() => void retry()}
				disabled={pending}
				className="mt-2 rounded-md bg-red-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-800 disabled:cursor-wait disabled:opacity-60"
			>
				{t("compose.retrySend")}
			</button>
		</div>
	);
}
