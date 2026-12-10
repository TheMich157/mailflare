"use client";

import Link from "next/link";
import { Menu, TextAlignJustify } from "@/components/icons";
import { useBranding } from "./branding-provider";
import { useSidebar } from "./sidebar-state";
import type { SidebarHeaderProps } from "./sidebar-state-types";
import { Tooltip } from "./ui/tooltip";
import { useLanguage } from "./language-provider";
import { ProductMark } from "./product-mark";

export function SidebarHeader({ href, label }: SidebarHeaderProps) {
	const { t } = useLanguage();
	const branding = useBranding();
	const { minimal, toggle } = useSidebar();
	const toggleButton = <button type="button" onClick={toggle} className="app-nav-item flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" aria-label={minimal ? t("navigation.expandMenu") : t("navigation.collapseMenu")}>
		{minimal ? <img src={branding.iconUrl} height={32} width={32} alt="" className="rounded-lg" /> : <Menu size={20} />}
	</button>;
	return (
		<div className={`mb-3 flex items-center ${minimal ? "h-10" : "gap-2 px-1"}`}>
			{minimal ? <Tooltip label={t("navigation.expandMenu")} placement="right">{toggleButton}</Tooltip> : toggleButton}
			{!minimal && <Link href={href} className="flex min-w-0 items-center gap-2.5"><img src={branding.iconUrl} height={32} width={32} alt="" className="h-8 w-8 rounded-lg" /><ProductMark name={label ?? branding.appName} /></Link>}
		</div>
	);
}
