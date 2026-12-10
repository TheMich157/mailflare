import { COMPANY_NAME } from "@/lib/branding/product-name";
import { cn } from "@/lib/utils";

/** ClipSync wordmark stacked over the product name. `tone` matches the surface behind it. */
export function ProductMark({ name, tone = "rail" }: { name: string; tone?: "rail" | "inverse" }) {
	const inverse = tone === "inverse";
	return (
		<span className="min-w-0 leading-tight">
			<span className={cn("block text-[10px] font-semibold uppercase tracking-[0.18em]", inverse ? "text-blue-200/80" : "text-[var(--rail-muted)]")}>
				{COMPANY_NAME}
			</span>
			<span className={cn("block truncate text-[15px] font-semibold", inverse ? "text-white" : "text-[var(--rail-fg)]")}>
				{name}
			</span>
		</span>
	);
}
