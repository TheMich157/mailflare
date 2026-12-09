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
import { useCurrentUser } from "@/hooks/use-current-user";
import { defaultTranslator } from "@/lib/i18n/utils";
import { AccountAliases } from "./account-aliases";
import { AccountsTable } from "./accounts-table";
import { DeleteAccountsDialog } from "./delete-accounts-dialog";
import { DirectoryEditDialog } from "@/components/contacts/directory-edit-dialog";
import type { CompanyDirectoryEntry } from "@/lib/company/directory";
import type { Account, AccountAliasDraft, AccountResponse, Domain } from "./types";

type SharedMailboxRow = {
	id: string;
	localPart: string;
	hostname: string;
	displayName: string | null;
	type: string;
	disabled?: boolean;
};

const DEPARTMENT_PRESETS = [
	{ localPart: "hr", displayName: "Human Resources" },
	{ localPart: "support", displayName: "Customer Support" },
	{ localPart: "billing", displayName: "Billing & Finance" },
	{ localPart: "sales", displayName: "Sales Team" },
	{ localPart: "security", displayName: "Security Desk" },
	{ localPart: "info", displayName: "General Inquiries" },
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
	const [mintedFlectar, setMintedFlectar] = useState<{ email: string; sessionUrl: string; appPassword: string } | null>(null);
	const [copiedField, setCopiedField] = useState<string | null>(null);
	const [sharedMailboxes, setSharedMailboxes] = useState<SharedMailboxRow[]>([]);
	const [deptOpen, setDeptOpen] = useState(false);
	const [deptLocalPart, setDeptLocalPart] = useState("");
	const [deptDisplayName, setDeptDisplayName] = useState("");
	const [deptDomainId, setDeptDomainId] = useState("");
	const [deptSaving, setDeptSaving] = useState(false);
	const [directoryById, setDirectoryById] = useState<Record<string, CompanyDirectoryEntry>>({});
	const [editingDirectory, setEditingDirectory] = useState<CompanyDirectoryEntry | null>(null);
	const jmapUrl = typeof window !== "undefined" ? `${window.location.origin}/.well-known/jmap` : "/.well-known/jmap";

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
			const response = await authFetch("/api/mailboxes", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					domainId: deptDomainId || domainId,
					localPart: deptLocalPart.trim().toLowerCase(),
					displayName: deptDisplayName.trim() || deptLocalPart.trim(),
					type: "shared",
				}),
			});
			const data = (await response.json()) as { error?: unknown };
			if (!response.ok) {
				throw new Error(typeof data.error === "string" ? data.error : "Could not create department inbox");
			}
			setDeptLocalPart("");
			setDeptDisplayName("");
			setDeptOpen(false);
			await loadSharedMailboxes();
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

	async function mintFlectarKey(account: Account) {
		setMintingId(account.id);
		setMessage(null);
		try {
			const response = await authFetch(`/api/accounts/${account.id}/flectar-key`, { method: "POST" });
			const data = (await response.json()) as { jmap?: { email: string; sessionUrl: string; appPassword: string }; error?: string };
			if (!response.ok || !data.jmap) throw new Error(data.error ?? "Failed to mint Flectar Mail key");
			setMintedFlectar(data.jmap);
		} catch (error) {
			setMessage(error instanceof Error ? error.message : "Failed to mint Flectar Mail key");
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
			const response = await authFetch("/api/accounts", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ username, domainId, password, role, useAllDomains, aliases: aliases.map(({ domainId, localPart }) => ({ domainId, localPart })) }),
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
				<p className="mt-1.5 text-sm text-neutral-500">Create individual staff login accounts (e.g. alex@) separately from shared department inboxes (e.g. hr@, support@, billing@).</p>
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
		<div className="rounded-2xl border border-blue-200/80 bg-gradient-to-r from-blue-50/90 to-indigo-50/70 p-4 dark:border-blue-500/25 dark:from-blue-950/35 dark:to-indigo-950/25">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<div className="space-y-1">
					<div className="flex items-center gap-2">
						<span className="inline-flex items-center rounded-full bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">Flectar Mail Ready</span>
						<h2 className="text-sm font-semibold text-neutral-900">Company Native Desktop Client (~20 MB RAM)</h2>
					</div>
					<p className="text-xs text-neutral-600">Click <strong>Flectar Key</strong> on any account below to mint a JMAP app password, or manage all company accounts directly inside Flectar Mail (Settings → Company Mail).</p>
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
				<h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Department & Shared Inboxes (hr@, support@, billing@)</h2>
				<span className="text-xs text-neutral-500">{sharedMailboxes.length} inbox(es)</span>
			</div>
			<div className="overflow-hidden rounded-3xl bg-white">
				{sharedMailboxes.length === 0 ? (
					<div className="flex flex-col items-start justify-between gap-3 px-5 py-5 sm:flex-row sm:items-center">
						<p className="text-sm text-neutral-500">No shared department inboxes yet. Create addresses like <strong>hr@</strong>, <strong>support@</strong>, or <strong>billing@</strong> that multiple staff members can access without sharing a login.</p>
						{canManage && <Button variant="outline" size="sm" onClick={() => setDeptOpen(true)}><Plus className="h-4 w-4" />Create Department Inbox</Button>}
					</div>
				) : (
					sharedMailboxes.map((mbx) => {
						const dir = directoryById[`mailbox:${mbx.id}`];
						return (
						<div key={mbx.id} className="flex items-center justify-between gap-4 border-b border-neutral-100 px-5 py-3.5 last:border-b-0 hover:bg-neutral-50">
							<div className="min-w-0">
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="truncate font-semibold text-neutral-900">{mbx.displayName || mbx.localPart}</span>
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
					<DialogDescription>Shared inboxes (like hr@, support@, billing@) do not need their own password — assign staff members to read and reply from them.</DialogDescription>
				</DialogHeader>
				<form onSubmit={createDepartmentMailbox}>
					<fieldset disabled={deptSaving} className="space-y-4">
						<div className="space-y-1.5">
							<Label>Quick presets</Label>
							<div className="flex flex-wrap gap-1.5">
								{DEPARTMENT_PRESETS.map((preset) => (
									<button
										key={preset.localPart}
										type="button"
										onClick={() => {
											setDeptLocalPart(preset.localPart);
											setDeptDisplayName(preset.displayName);
										}}
										className="rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-xs font-medium text-neutral-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700"
									>
										{preset.localPart}@
									</button>
								))}
							</div>
						</div>
						<div className="space-y-2">
							<Label htmlFor="dept-address">Department Address</Label>
							<div className="flex h-10 overflow-hidden rounded-md border border-neutral-200 bg-white">
								<Input id="dept-address" value={deptLocalPart} onChange={(event) => setDeptLocalPart(event.target.value)} placeholder="hr" className="min-w-0 flex-1 rounded-none border-0 shadow-none" required />
								<span className="flex items-center text-sm text-neutral-500">@</span>
								<Select aria-label="Department domain" value={deptDomainId || domainId} onChange={(event) => setDeptDomainId(event.target.value)} containerClassName="min-w-0 max-w-[55%] shrink-0 rounded-none border-0 px-0" className="bg-transparent px-3 text-sm" required>
									<option value="">Select domain</option>
									{domains.map((domain) => <option key={domain.id} value={domain.id}>{domain.hostname}</option>)}
								</Select>
							</div>
						</div>
						<div className="space-y-2">
							<Label htmlFor="dept-name">Department Name</Label>
							<Input id="dept-name" value={deptDisplayName} onChange={(event) => setDeptDisplayName(event.target.value)} placeholder="Human Resources" required />
						</div>
						<div className="flex justify-end gap-2">
							<Button type="button" variant="outline" onClick={() => setDeptOpen(false)}>Cancel</Button>
							<Button type="submit" disabled={deptSaving || !(deptDomainId || domainId)}>{deptSaving ? "Creating…" : "Create Department Inbox"}</Button>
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
		<Dialog open={createOpen} onOpenChange={setCreateOpen}><DialogContent className="max-h-[calc(100dvh-4rem)] w-[min(640px,calc(100vw-32px))] overflow-y-auto"><DialogHeader><DialogTitle>Create Staff Profile</DialogTitle><DialogDescription>Creates a personal login account with its own password/passkey and personal mailbox (e.g. alex@). For shared team addresses like hr@ or support@, use New Department Inbox instead.</DialogDescription></DialogHeader><form onSubmit={createAccount}><fieldset disabled={saving} className="space-y-4">
			<div className="space-y-2"><Label htmlFor="account-username">{t("auth.email")}</Label><div className="flex h-10 overflow-hidden rounded-md border border-neutral-200 bg-white"><Input id="account-username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder={t("accounts.username")} className="min-w-0 flex-1 rounded-none border-0 shadow-none" required /><span className="flex items-center text-sm text-neutral-500">@</span><Select aria-label={t("accounts.domain")} value={domainId} onChange={(event) => setDomainId(event.target.value)} containerClassName="min-w-0 max-w-[55%] shrink-0 rounded-none border-0 px-0" className="bg-transparent px-3 text-sm" required><option value="">{t("accounts.selectDomain")}</option>{domains.map((domain) => <option key={domain.id} value={domain.id}>{domain.hostname}</option>)}</Select></div></div>
			<div className="space-y-2"><Label htmlFor="account-password">{t("auth.password")}</Label><Input id="account-password" type="password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
			{canChooseRole && <div className="space-y-2"><Label htmlFor="account-role">{t("accounts.role")}</Label><Select id="account-role" value={role} onChange={(event) => setRole(event.target.value as "admin" | "user")} containerClassName="h-10 w-full bg-white px-0" className="px-3 text-sm"><option value="user">{t("accounts.roleUser")}</option><option value="admin">{t("accounts.roleAdmin")}</option></Select></div>}
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="space-y-1.5"><Label htmlFor="account-position">Position / Title (optional)</Label><Input id="account-position" value={newPosition} onChange={(event) => setNewPosition(event.target.value)} placeholder="e.g. Support Lead" /></div>
				<div className="space-y-1.5"><Label htmlFor="account-discord-user">Discord Username (optional)</Label><Input id="account-discord-user" value={newDiscordUsername} onChange={(event) => setNewDiscordUsername(event.target.value)} placeholder="e.g. alex" /></div>
			</div>
			<div className="space-y-1.5"><Label htmlFor="account-discord-id">Discord User ID (optional, for clickable profile link)</Label><Input id="account-discord-id" value={newDiscordUserId} onChange={(event) => setNewDiscordUserId(event.target.value)} placeholder="e.g. 123456789012345678" /></div>
			<AccountAliases domains={domains} domainId={domainId} username={username} useAllDomains={useAllDomains} onUseAllDomainsChange={setUseAllDomains} aliases={aliases} onAliasesChange={setAliases} />
			{message && <p role="alert" className="text-sm text-red-600">{message}</p>}<Button type="submit" disabled={saving || !domainId}>{saving ? t("accounts.creating") : t("accounts.create")}</Button>
		</fieldset></form></DialogContent></Dialog>
	</div>;
}
