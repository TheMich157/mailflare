"use client";

import Link from "next/link";
import { mobilePrimaryActionClass } from "@/components/page-header-utils";
import { useEffect, useState } from "react";
import { Plus } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { authFetch } from "@/lib/auth/client";
import { StepUpDialog } from "@/components/settings/step-up-dialog";
import { useCurrentUser } from "@/hooks/use-current-user";
import { defaultTranslator } from "@/lib/i18n/utils";
import { AccountAliases } from "./account-aliases";
import { AccountsTable } from "./accounts-table";
import { DeleteAccountsDialog } from "./delete-accounts-dialog";
import { DirectoryEditDialog } from "@/components/contacts/directory-edit-dialog";
import type { CompanyDirectoryEntry } from "@/lib/company/directory";
import { DEPARTMENT_PRESET_SLUGS, getDepartmentBadgeLabel, isAllowedCompanyHostname, isApexHostname } from "@/lib/company/domain-policy";
import type { Account, AccountAliasDraft, AccountResponse, Domain } from "./types";

type SharedMailboxRow = {
	id: string;
	localPart: string;
	hostname: string;
	displayName: string | null;
	type: string;
	disabled?: boolean;
};

const DEPARTMENT_INBOX_PRESETS = [
	{ localPart: "mail", useHrSubdomain: true, displayName: "Human Resources" },
	{ localPart: "support", useHrSubdomain: false, displayName: "Customer Support" },
	{ localPart: "billing", useHrSubdomain: false, displayName: "Billing & Finance" },
	{ localPart: "dev", useHrSubdomain: false, displayName: "Development" },
	{ localPart: "sales", useHrSubdomain: false, displayName: "Sales Team" },
	{ localPart: "security", useHrSubdomain: false, displayName: "Security Desk" },
	{ localPart: "info", useHrSubdomain: false, displayName: "General Inquiries" },
];

async function fetchAccounts(): Promise<AccountResponse> {
	const response = await authFetch("/api/accounts");
	const data = (await response.json()) as AccountResponse;
	if (!response.ok) throw new Error(data.error ?? defaultTranslator("accounts.loadFailed"));
	return data;
}

export default function AccountsPage() {
	const { t } = useLanguage();
	const currentUser = useCurrentUser();
	const canManage = !!currentUser && (currentUser.isPrimaryAdmin || currentUser.canManageUsers);
	const canChooseRole = !!currentUser?.isPrimaryAdmin;
	const [accounts, setAccounts] = useState<Account[]>([]);
	const [domains, setDomains] = useState<Domain[]>([]);
	const [username, setUsername] = useState("");
	const [domainId, setDomainId] = useState("");
	const [role, setRole] = useState<"admin" | "user">("user");
	const [password, setPassword] = useState("");
	const [newPosition, setNewPosition] = useState("");
	const [newDiscordUsername, setNewDiscordUsername] = useState("");
	const [newDiscordUserId, setNewDiscordUserId] = useState("");
	const [accountTier, setAccountTier] = useState<"department_staff" | "hr_subdomain" | "official_holder">("department_staff");
	const [staffDepartment, setStaffDepartment] = useState("support");
	const [deptUsesHrSubdomain, setDeptUsesHrSubdomain] = useState(true);
	const [useAllDomains, setUseAllDomains] = useState(false);
	const [aliases, setAliases] = useState<AccountAliasDraft[]>([]);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [createOpen, setCreateOpen] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [restoringId, setRestoringId] = useState<string | null>(null);
	const [mintingId, setMintingId] = useState<string | null>(null);
	const [mintTarget, setMintTarget] = useState<Account | null>(null);
	const [mintedFlectar, setMintedFlectar] = useState<{ email: string; sessionUrl: string; appPassword: string } | null>(null);
	const [copiedField, setCopiedField] = useState<string | null>(null);
	const [sharedMailboxes, setSharedMailboxes] = useState<SharedMailboxRow[]>([]);
	const [deptOpen, setDeptOpen] = useState(false);
	const [deptLocalPart, setDeptLocalPart] = useState("mail");
	const [deptDisplayName, setDeptDisplayName] = useState("");
	const [deptDomainId, setDeptDomainId] = useState("");
	const [deptSaving, setDeptSaving] = useState(false);
	const [directoryById, setDirectoryById] = useState<Record<string, CompanyDirectoryEntry>>({});
	const [editingDirectory, setEditingDirectory] = useState<CompanyDirectoryEntry | null>(null);
	const jmapUrl = typeof window !== "undefined" ? `${window.location.origin}/.well-known/jmap` : "/.well-known/jmap";
	const apexDomain =
		domains.find((d) => isApexHostname(d.hostname)) ??
		[...domains].sort((a, b) => a.hostname.split(".").length - b.hostname.split(".").length)[0] ??
		null;
	const aliasDomains = domains.filter((d) => isAllowedCompanyHostname(d.hostname));

	async function ensureHrSubdomainId(): Promise<string> {
		if (!apexDomain) throw new Error("Add your primary company domain first");
		const targetHost = `hr.${apexDomain.hostname}`.toLowerCase();
		const existing = domains.find((d) => d.hostname.toLowerCase() === targetHost);
		if (existing) return existing.id;

		const response = await authFetch("/api/company/subdomains", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ department: "hr", parentDomainId: apexDomain.id }),
		});
		const data = (await response.json()) as { domain?: Domain; error?: unknown };
		if (!response.ok || !data.domain) {
			throw new Error(typeof data.error === "string" ? data.error : `Failed to provision ${targetHost}`);
		}
		setDomains((prev) => (prev.some((d) => d.id === data.domain!.id) ? prev : [...prev, data.domain!]));
		return data.domain.id;
	}

	async function loadDirectory() {
		try {
			const response = await authFetch("/api/company-directory");
			if (!response.ok) return;
			const data = (await response.json()) as { entries?: CompanyDirectoryEntry[] };
			const map: Record<string, CompanyDirectoryEntry> = {};
			for (const entry of data.entries ?? []) map[entry.id] = entry;
			setDirectoryById(map);
		} catch {}
	}

	async function loadSharedMailboxes() {
		try {
			const response = await authFetch("/api/mailboxes");
			if (!response.ok) return;
			const data = (await response.json()) as { mailboxes?: SharedMailboxRow[] };
			setSharedMailboxes((data.mailboxes ?? []).filter((mbx) => mbx.type === "shared"));
		} catch {}
	}

	async function createDepartmentMailbox(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setDeptSaving(true);
		setMessage(null);
		try {
			const targetDomainId = deptUsesHrSubdomain
				? await ensureHrSubdomainId()
				: (apexDomain?.id ?? deptDomainId ?? domainId);
			const response = await authFetch("/api/mailboxes", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					domainId: targetDomainId,
					localPart: (deptLocalPart.trim() || (deptUsesHrSubdomain ? "mail" : "support")).toLowerCase(),
					displayName: deptDisplayName.trim() || (deptUsesHrSubdomain ? "Human Resources" : deptLocalPart.trim()),
					type: "shared",
				}),
			});
			const data = (await response.json()) as { error?: unknown };
			if (!response.ok) {
				throw new Error(typeof data.error === "string" ? data.error : "Could not create department inbox");
			}
			setDeptLocalPart("mail");
			setDeptDisplayName("");
			setDeptOpen(false);
			await Promise.all([loadSharedMailboxes(), loadDirectory()]);
		} catch (error) {
			setMessage(error instanceof Error ? error.message : "Could not create department inbox");
		} finally {
			setDeptSaving(false);
		}
	}

	async function copyText(key: string, value: string) {
		try {
			await navigator.clipboard.writeText(value);
			setCopiedField(key);
			setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 1800);
		} catch {}
	}

	function mintFlectarKey(account: Account) {
		if (account.role === "admin" && account.id !== currentUser?.id) {
			setMessage("An admin can only mint their own Flectar Mail key.");
			return;
		}
		setMessage(null);
		setMintTarget(account);
	}

	async function mintFlectarKeyAfterStepUp(stepUpToken: string) {
		const account = mintTarget;
		if (!account) return;
		setMintingId(account.id);
		setMessage(null);
		try {
			const response = await authFetch(`/api/accounts/${account.id}/flectar-key`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ stepUpToken }),
			});
			const data = (await response.json()) as { jmap?: { email: string; sessionUrl: string; appPassword: string }; error?: string };
			if (!response.ok || !data.jmap) throw new Error(data.error ?? "Failed to mint Flectar Mail key");
			setMintTarget(null);
			setMintedFlectar(data.jmap);
		} catch (error) {
			setMessage(error instanceof Error ? error.message : "Failed to mint Flectar Mail key");
			return true;
		} finally {
			setMintingId(null);
		}
	}

	async function loadAccounts() {
		const data = await fetchAccounts();
		setAccounts(data.accounts ?? []);
	}

	useEffect(() => {
		fetchAccounts().then(async (list) => {
			setAccounts(list.accounts ?? []);
			const response = await authFetch("/api/domains");
			const data = (await response.json()) as { domains?: Domain[]; error?: string };
			if (!response.ok) throw new Error(data.error ?? t("accounts.domainsFailed"));
			setDomains(data.domains ?? []);
			setDomainId(data.domains?.[0]?.id ?? "");
			setDeptDomainId(data.domains?.[0]?.id ?? "");
			await Promise.all([loadSharedMailboxes(), loadDirectory()]);
		}).catch((error) => {
			setMessage(error instanceof Error ? error.message : t("accounts.loadFailed"));
		}).finally(() => setLoading(false));
	}, []);

	async function createAccount(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSaving(true);
		setMessage(null);
		try {
			const isOfficial = accountTier === "official_holder" && canChooseRole;
			const isHr = accountTier === "hr_subdomain";
			const targetDomainId = isHr
				? await ensureHrSubdomainId()
				: (apexDomain?.id ?? domainId);
			const cleanUser = username.trim().toLowerCase();
			const cleanDept = staffDepartment.trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
			const finalUsername = accountTier === "department_staff"
				? (cleanUser.includes(".") ? cleanUser : `${cleanUser}.${cleanDept}`)
				: cleanUser;
			const effectiveRole: "admin" | "user" = isOfficial ? "admin" : role;

			const response = await authFetch("/api/accounts", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					username: finalUsername,
					domainId: targetDomainId,
					password,
					role: effectiveRole,
					useAllDomains: isOfficial ? useAllDomains : false,
					aliases: aliases.map(({ domainId, localPart }) => ({ domainId, localPart })),
				}),
			});
			const data = (await response.json()) as AccountResponse & { account?: { id: string } };
			if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : t("accounts.checkDetails"));
			if (data.account?.id && (newPosition.trim() || newDiscordUsername.trim() || newDiscordUserId.trim())) {
				await authFetch("/api/company-directory", {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						entryId: `user:${data.account.id}`,
						position: newPosition.trim(),
						discordUsername: newDiscordUsername.trim(),
						discordUserId: newDiscordUserId.trim(),
					}),
				}).catch(() => {});
			}
			setUsername("");
			setPassword("");
			setNewPosition("");
			setNewDiscordUsername("");
			setNewDiscordUserId("");
			setUseAllDomains(false);
			setAliases([]);
			setCreateOpen(false);
			await Promise.all([loadAccounts(), loadDirectory()]);
		} catch (error) {
			setMessage(error instanceof Error ? error.message : t("accounts.createFailed"));
		} finally {
			setSaving(false);
		}
	}

	async function restoreAccount(account: Account) {
		setRestoringId(account.id);
		setMessage(null);
		try {
			const response = await authFetch(`/api/accounts/${account.id}/restore`, { method: "POST" });
			const data = (await response.json()) as { error?: string };
			if (!response.ok) throw new Error(data.error ?? t("accounts.restoreFailed"));
			await loadAccounts();
		} catch (error) {
			setMessage(error instanceof Error ? error.message : t("accounts.restoreFailed"));
		} finally {
			setRestoringId(null);
		}
	}

	return <div className="space-y-6">
		<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
			<div>
				<h1 className="text-2xl md:text-3xl font-medium text-neutral-900">Staff Profiles & Department Inboxes</h1>
				<p className="mt-1.5 text-sm text-neutral-500">Official Holders use <strong>name@{apexDomain?.hostname || "clipsyncloud.com"}</strong>, HR uses <strong>@hr.{apexDomain?.hostname || "clipsyncloud.com"}</strong>, and other department staff use <strong>name.department@{apexDomain?.hostname || "clipsyncloud.com"}</strong>.</p>
			</div>
			{canManage && (
				<div className="flex flex-wrap items-center gap-2">
					<Button variant="outline" onClick={() => setDeptOpen(true)}>
						<Plus className="h-4 w-4" />
						New Department Inbox
					</Button>
					<Button className={mobilePrimaryActionClass} onClick={() => setCreateOpen(true)}>
						<Plus className="h-4 w-4" />
						New Staff Profile
					</Button>
				</div>
			)}
		</div>
		<div className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<div className="min-w-0 space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						<span className="inline-flex items-center rounded-full bg-[#101828] px-2 py-0.5 text-[11px] font-semibold text-white">Flectar Mail</span>
						<h2 className="text-sm font-semibold text-neutral-900">Desktop client for these accounts</h2>
					</div>
					<p className="text-xs leading-5 text-neutral-600">Sign into the Flectar Mail desktop app directly with your email and regular mail password (or mint an optional <strong>Flectar Key</strong> below).</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="button" variant="outline" size="sm" className="h-8 rounded-lg text-xs" onClick={() => copyText("jmap-url", jmapUrl)}>{copiedField === "jmap-url" ? "Copied JMAP URL" : "Copy JMAP URL"}</Button>
					<a href="https://github.com/TheMich157/mailflare/actions/workflows/build-desktop.yml" target="_blank" rel="noreferrer" className="inline-flex h-8 items-center rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700">Get Flectar Desktop</a>
				</div>
			</div>
		</div>
		{message && !createOpen && <p role="alert" className="text-sm text-red-600">{message}</p>}
		<div className="space-y-2">
			<div className="flex items-center justify-between">
				<h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Staff Profiles (Individual Logins)</h2>
				<span className="text-xs text-neutral-500">{accounts.length} profile(s)</span>
			</div>
			<AccountsTable accounts={accounts} currentUserId={currentUser?.id} isPrimaryAdmin={!!currentUser?.isPrimaryAdmin} loading={loading} selected={selected} onSelectedChange={setSelected} onDeleteSelected={() => setDeleteOpen(true)} onRestore={restoreAccount} restoringId={restoringId} onMintFlectarKey={canManage ? mintFlectarKey : undefined} mintingId={mintingId} directoryById={directoryById} onEditDirectory={canManage ? (acc) => {
				const existing = directoryById[`user:${acc.id}`];
				setEditingDirectory(existing ?? {
					id: `user:${acc.id}`,
					kind: "staff",
					targetId: acc.id,
					name: acc.name,
					email: acc.email,
					otherEmails: [],
					role: acc.isPrimaryAdmin ? "primary_admin" : acc.role === "admin" ? "admin" : "staff",
					position: acc.isPrimaryAdmin ? "Primary Admin" : acc.role === "admin" ? "Administrator" : "Staff Member",
					discordUsername: "",
					discordUserId: "",
					createdAt: acc.createdAt ?? new Date().toISOString(),
					disabled: !!acc.disabled,
					hasAvatar: !!acc.hasAvatar,
					avatarUrl: null,
				});
			} : undefined} />
		</div>

		<div className="space-y-2">
			<div className="flex items-center justify-between">
				<h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Department & Shared Inboxes (mail@hr., support@, billing@)</h2>
				<span className="text-xs text-neutral-500">{sharedMailboxes.length} inbox(es)</span>
			</div>
			<div className="overflow-hidden rounded-3xl bg-white">
				{sharedMailboxes.length === 0 ? (
					<div className="flex flex-col items-start justify-between gap-3 px-5 py-5 sm:flex-row sm:items-center">
						<p className="text-sm text-neutral-500">No shared department inboxes yet. Create HR (<strong>mail@hr.{apexDomain?.hostname || "clipsyncloud.com"}</strong>) or department inboxes like <strong>support@{apexDomain?.hostname || "clipsyncloud.com"}</strong> and <strong>billing@{apexDomain?.hostname || "clipsyncloud.com"}</strong>.</p>
						{canManage && <Button variant="outline" size="sm" onClick={() => setDeptOpen(true)}><Plus className="h-4 w-4" />Create Department Inbox</Button>}
					</div>
				) : (
					sharedMailboxes.map((mbx) => {
						const dir = directoryById[`mailbox:${mbx.id}`];
						const deptBadge = getDepartmentBadgeLabel(`${mbx.localPart}@${mbx.hostname}`);
						return (
						<div key={mbx.id} className="flex items-center justify-between gap-4 border-b border-neutral-100 px-5 py-3.5 last:border-b-0 hover:bg-neutral-50">
							<div className="min-w-0">
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="truncate font-semibold text-neutral-900">{mbx.displayName || mbx.localPart}</span>
									{deptBadge && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800">{deptBadge.label}</span>}
									<span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-700">{dir?.position || "Department"}</span>
									{dir?.discordUsername && <span className="rounded-full bg-[#5865F2]/10 px-2 py-0.5 text-[11px] font-medium text-[#5865F2]">@{dir.discordUsername}</span>}
								</div>
								<span className="block truncate text-sm text-neutral-500">{mbx.localPart}@{mbx.hostname}</span>
							</div>
							<div className="flex shrink-0 items-center gap-2">
								{canManage && (
									<Button
										type="button"
										variant="ghost"
										size="sm"
										className="h-8 rounded-lg px-2.5 text-xs"
										onClick={() => {
											const existing = directoryById[`mailbox:${mbx.id}`];
											setEditingDirectory(existing ?? {
												id: `mailbox:${mbx.id}`,
												kind: "department",
												targetId: mbx.id,
												name: mbx.displayName || mbx.localPart,
												email: `${mbx.localPart}@${mbx.hostname}`,
												otherEmails: [],
												role: "department",
												position: "Department Inbox",
												discordUsername: "",
												discordUserId: "",
												createdAt: new Date().toISOString(),
												disabled: !!mbx.disabled,
												hasAvatar: false,
												avatarUrl: null,
											});
										}}
									>
										Profile
									</Button>
								)}
								<Link href={`/mailboxes/${mbx.id}`} className="inline-flex h-8 shrink-0 items-center rounded-lg border border-neutral-200 px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-100">
									Manage Access
								</Link>
							</div>
						</div>
						);
					})
				)}
			</div>
		</div>

		<Dialog open={deptOpen} onOpenChange={setDeptOpen}>
			<DialogContent className="w-[min(560px,calc(100vw-32px))]">
				<DialogHeader>
					<DialogTitle>Create Department / Shared Inbox</DialogTitle>
					<DialogDescription>HR uses the hr.{apexDomain?.hostname || "clipsyncloud.com"} subdomain. Other shared department inboxes live on @{apexDomain?.hostname || "clipsyncloud.com"}.</DialogDescription>
				</DialogHeader>
				<form onSubmit={createDepartmentMailbox}>
					<fieldset disabled={deptSaving} className="space-y-4">
						<div className="space-y-1.5">
							<Label>Department presets</Label>
							<div className="flex flex-wrap gap-1.5">
								{DEPARTMENT_INBOX_PRESETS.map((preset) => {
									const active = deptUsesHrSubdomain === preset.useHrSubdomain && deptLocalPart === preset.localPart;
									return (
										<button
											key={`${preset.useHrSubdomain ? "hr" : "apex"}-${preset.localPart}`}
											type="button"
											onClick={() => {
												setDeptUsesHrSubdomain(preset.useHrSubdomain);
												setDeptLocalPart(preset.localPart);
												setDeptDisplayName(preset.displayName);
											}}
											className={`rounded-full border px-2.5 py-1 text-xs font-medium ${active ? "border-blue-500 bg-blue-50 text-blue-700" : "border-neutral-200 bg-neutral-50 text-neutral-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700"}`}
										>
											{preset.localPart}@{preset.useHrSubdomain ? `hr.${apexDomain?.hostname || "domain"}` : (apexDomain?.hostname || "domain")}
										</button>
									);
								})}
							</div>
						</div>
						<div className="grid grid-cols-2 gap-2">
							<button
								type="button"
								onClick={() => { setDeptUsesHrSubdomain(true); if (!deptLocalPart || deptLocalPart === "support") setDeptLocalPart("mail"); }}
								className={`rounded-xl border p-2.5 text-left transition-colors ${deptUsesHrSubdomain ? "border-blue-500 bg-blue-50/70" : "border-neutral-200 bg-white hover:bg-neutral-50"}`}
							>
								<p className="text-xs font-semibold text-neutral-900">HR Subdomain</p>
								<p className="mt-0.5 text-[11px] text-neutral-500">mail@hr.{apexDomain?.hostname || "clipsyncloud.com"}</p>
							</button>
							<button
								type="button"
								onClick={() => { setDeptUsesHrSubdomain(false); if (deptLocalPart === "mail") setDeptLocalPart("support"); }}
								className={`rounded-xl border p-2.5 text-left transition-colors ${!deptUsesHrSubdomain ? "border-blue-500 bg-blue-50/70" : "border-neutral-200 bg-white hover:bg-neutral-50"}`}
							>
								<p className="text-xs font-semibold text-neutral-900">Department (Main Domain)</p>
								<p className="mt-0.5 text-[11px] text-neutral-500">support@{apexDomain?.hostname || "clipsyncloud.com"}</p>
							</button>
						</div>
						<div className="space-y-2">
							<Label htmlFor="dept-address">Department Address</Label>
							<div className="flex h-10 overflow-hidden rounded-md border border-neutral-200 bg-white">
								<Input id="dept-address" value={deptLocalPart} onChange={(event) => setDeptLocalPart(event.target.value)} placeholder={deptUsesHrSubdomain ? "mail" : "support"} className="min-w-0 flex-1 rounded-none border-0 shadow-none" required />
								<span className="flex items-center pr-3 text-sm text-neutral-500">@{deptUsesHrSubdomain ? `hr.${apexDomain?.hostname || "clipsyncloud.com"}` : (apexDomain?.hostname || "clipsyncloud.com")}</span>
							</div>
						</div>
						<div className="space-y-2">
							<Label htmlFor="dept-name">Department Name</Label>
							<Input id="dept-name" value={deptDisplayName} onChange={(event) => setDeptDisplayName(event.target.value)} placeholder={deptUsesHrSubdomain ? "Human Resources" : "Customer Support"} required />
						</div>
						<div className="flex justify-end gap-2">
							<Button type="button" variant="outline" onClick={() => setDeptOpen(false)}>Cancel</Button>
							<Button type="submit" disabled={deptSaving || !apexDomain || !deptLocalPart.trim()}>{deptSaving ? "Provisioning…" : "Create Department Inbox"}</Button>
						</div>
					</fieldset>
				</form>
			</DialogContent>
		</Dialog>
		<Dialog open={!!mintedFlectar} onOpenChange={(open) => { if (!open) setMintedFlectar(null); }}>
			<DialogContent className="w-[min(520px,calc(100vw-32px))]">
				<DialogHeader>
					<DialogTitle>Flectar Mail Connection Key</DialogTitle>
					<DialogDescription>Copy this one-time JMAP app password and paste it into Flectar Mail (Mailflare / Company Mail). It will not be shown again.</DialogDescription>
				</DialogHeader>
				{mintedFlectar && <div className="space-y-3 text-sm">
					<div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 space-y-2">
						<div className="flex items-center justify-between gap-2"><span className="text-xs text-neutral-500">Email</span><Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => copyText("m-email", mintedFlectar.email)}>{copiedField === "m-email" ? "Copied" : "Copy"}</Button></div>
						<p className="font-mono text-xs break-all text-neutral-900">{mintedFlectar.email}</p>
					</div>
					<div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 space-y-2">
						<div className="flex items-center justify-between gap-2"><span className="text-xs text-neutral-500">JMAP Discovery URL</span><Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => copyText("m-url", mintedFlectar.sessionUrl)}>{copiedField === "m-url" ? "Copied" : "Copy"}</Button></div>
						<p className="font-mono text-xs break-all text-neutral-900">{mintedFlectar.sessionUrl}</p>
					</div>
					<div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 space-y-2">
						<div className="flex items-center justify-between gap-2"><span className="text-xs font-medium text-blue-700">App Password (shown once)</span><Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => copyText("m-pass", mintedFlectar.appPassword)}>{copiedField === "m-pass" ? "Copied" : "Copy"}</Button></div>
						<p className="font-mono text-sm font-semibold break-all text-neutral-900">{mintedFlectar.appPassword}</p>
					</div>
					<div className="flex justify-end"><Button type="button" onClick={() => setMintedFlectar(null)}>Done</Button></div>
				</div>}
			</DialogContent>
		</Dialog>
		<DeleteAccountsDialog open={deleteOpen} onOpenChange={setDeleteOpen} accounts={accounts.filter((account) => selected.has(account.id))} candidates={accounts} onDeleted={async () => { setDeleteOpen(false); setSelected(new Set()); await loadAccounts(); }} />
		<DirectoryEditDialog entry={editingDirectory} onClose={() => setEditingDirectory(null)} onSaved={() => { void loadDirectory(); }} />
		<Dialog open={createOpen} onOpenChange={setCreateOpen}><DialogContent className="max-h-[calc(100dvh-4rem)] w-[min(640px,calc(100vw-32px))] overflow-y-auto"><DialogHeader><DialogTitle>Create Staff Profile</DialogTitle><DialogDescription>Official Holders get plain name@{apexDomain?.hostname || "clipsyncloud.com"}. HR uses @hr.{apexDomain?.hostname || "clipsyncloud.com"}. Other staff use name.department@{apexDomain?.hostname || "clipsyncloud.com"}.</DialogDescription></DialogHeader><form onSubmit={createAccount}><fieldset disabled={saving} className="space-y-4">
			<div className={`grid gap-2 ${canChooseRole ? "grid-cols-3" : "grid-cols-2"}`}>
				<button
					type="button"
					onClick={() => { setAccountTier("department_staff"); setRole("user"); setUseAllDomains(false); setAliases([]); }}
					className={`rounded-xl border p-3 text-left transition-colors ${accountTier === "department_staff" ? "border-blue-500 bg-blue-50/70" : "border-neutral-200 bg-white hover:bg-neutral-50"}`}
				>
					<p className="text-xs font-semibold text-neutral-900">Department Staff</p>
					<p className="mt-0.5 truncate text-[11px] text-neutral-500">name.{staffDepartment || "support"}@{apexDomain?.hostname || "clipsyncloud.com"}</p>
				</button>
				<button
					type="button"
					onClick={() => { setAccountTier("hr_subdomain"); setRole("user"); setUseAllDomains(false); setAliases([]); }}
					className={`rounded-xl border p-3 text-left transition-colors ${accountTier === "hr_subdomain" ? "border-sky-500 bg-sky-50/70" : "border-neutral-200 bg-white hover:bg-neutral-50"}`}
				>
					<p className="text-xs font-semibold text-neutral-900">HR Subdomain</p>
					<p className="mt-0.5 truncate text-[11px] text-neutral-500">name@hr.{apexDomain?.hostname || "clipsyncloud.com"}</p>
				</button>
				{canChooseRole && (
					<button
						type="button"
						onClick={() => { setAccountTier("official_holder"); setRole("admin"); setAliases([]); }}
						className={`rounded-xl border p-3 text-left transition-colors ${accountTier === "official_holder" ? "border-amber-500 bg-amber-50/70" : "border-neutral-200 bg-white hover:bg-neutral-50"}`}
					>
						<p className="text-xs font-semibold text-neutral-900">Official Holder</p>
						<p className="mt-0.5 truncate text-[11px] text-neutral-500">name@{apexDomain?.hostname || "clipsyncloud.com"}</p>
					</button>
				)}
			</div>
			{accountTier === "department_staff" && (
				<div className="space-y-1.5">
					<Label>Department</Label>
					<div className="flex flex-wrap gap-1.5">
						{DEPARTMENT_PRESET_SLUGS.map((dept) => (
							<button
								key={dept}
								type="button"
								onClick={() => setStaffDepartment(dept)}
								className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${staffDepartment === dept ? "border-blue-500 bg-blue-50 text-blue-700" : "border-neutral-200 bg-neutral-50 text-neutral-600 hover:border-blue-400"}`}
							>
								.{dept}
							</button>
						))}
					</div>
				</div>
			)}
			<div className="space-y-2">
				<Label htmlFor="account-username">{t("auth.email")}</Label>
				<div className="flex h-10 overflow-hidden rounded-md border border-neutral-200 bg-white">
					<Input id="account-username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder={accountTier === "hr_subdomain" ? "mail or alex" : "alex"} className="min-w-0 flex-1 rounded-none border-0 shadow-none" required />
					{accountTier === "department_staff" ? (
						<>
							<span className="flex items-center text-sm font-medium text-neutral-400">.</span>
							<Input aria-label="Staff department" value={staffDepartment} onChange={(event) => setStaffDepartment(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} placeholder="support" className="min-w-0 w-24 rounded-none border-0 shadow-none" required />
							<span className="flex items-center pr-3 text-sm text-neutral-500">@{apexDomain?.hostname || "clipsyncloud.com"}</span>
						</>
					) : accountTier === "hr_subdomain" ? (
						<span className="flex items-center px-3 text-sm font-medium text-sky-700">@hr.{apexDomain?.hostname || "clipsyncloud.com"}</span>
					) : (
						<span className="flex items-center px-3 text-sm font-medium text-amber-700">@{apexDomain?.hostname || "clipsyncloud.com"}</span>
					)}
				</div>
			</div>
			<div className="space-y-2"><Label htmlFor="account-password">{t("auth.password")}</Label><Input id="account-password" type="password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="space-y-1.5"><Label htmlFor="account-position">Position / Title (optional)</Label><Input id="account-position" value={newPosition} onChange={(event) => setNewPosition(event.target.value)} placeholder="e.g. HR Manager, Support Lead" /></div>
				<div className="space-y-1.5"><Label htmlFor="account-discord-user">Discord Username (optional)</Label><Input id="account-discord-user" value={newDiscordUsername} onChange={(event) => setNewDiscordUsername(event.target.value)} placeholder="e.g. alex" /></div>
			</div>
			<div className="space-y-1.5"><Label htmlFor="account-discord-id">Discord User ID (optional, for clickable profile link)</Label><Input id="account-discord-id" value={newDiscordUserId} onChange={(event) => setNewDiscordUserId(event.target.value)} placeholder="e.g. 123456789012345678" /></div>
			<AccountAliases domains={aliasDomains} domainId={domainId} username={username} useAllDomains={accountTier === "official_holder" ? useAllDomains : false} onUseAllDomainsChange={setUseAllDomains} showUseAllDomains={accountTier === "official_holder"} aliases={aliases} onAliasesChange={setAliases} />
			{message && <p role="alert" className="text-sm text-red-600">{message}</p>}<Button type="submit" disabled={saving || !apexDomain || (accountTier === "department_staff" && !staffDepartment.trim())}>{saving ? "Provisioning…" : (accountTier === "official_holder" ? "Create Official Holder" : accountTier === "hr_subdomain" ? "Create HR Profile" : "Create Staff Profile")}</Button>
		</fieldset></form></DialogContent></Dialog>
		<StepUpDialog
			open={!!mintTarget}
			hasPassword
			hasPasskey
			action="admin.app_password"
			targetUserId={mintTarget?.id}
			title="Mint a Flectar Mail key"
			description="Confirm it is you. The key is shown once and keeps working after you sign out."
			onOpenChange={(open) => { if (!open) setMintTarget(null); }}
			onAuthorized={mintFlectarKeyAfterStepUp}
		/>
	</div>;
}
