import { FileText, Inbox, Send, ShieldAlert, Trash2 } from "@/components/icons";
import type { HomeAction, LandingNavItem, SidebarItem } from "./types";

export const landingNavItems: LandingNavItem[] = [
	{ href: "#workflow", label: "Workflow" },
	{ href: "#domains", label: "Domains" },
	{ href: "#api", label: "API" },
];

export const sidebarItems: SidebarItem[] = [
	{ labelKey: "navigation.inbox", icon: Inbox, active: true },
	{ labelKey: "navigation.sent", icon: Send },
	{ labelKey: "navigation.drafts", icon: FileText },
	{ labelKey: "navigation.spam", icon: ShieldAlert },
	{ labelKey: "navigation.trash", icon: Trash2 },
];

export function getHomeActions(isLoggedIn: boolean): HomeAction[] {
	if (isLoggedIn) {
		return [{ href: "/inbox", labelKey: "home.dashboard", variant: "default" }];
	}

	return [
		{ href: "/login", labelKey: "home.logIn", variant: "outline" },
		{ href: "/setup", labelKey: "home.createAccount", variant: "default" },
	];
}
