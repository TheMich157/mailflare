"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, UsersRound } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { useCompose } from "@/components/compose/compose-context";
import { useSelectedMailbox } from "@/components/mailbox-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { List } from "@/components/ui/list";
import { SectionRowSkeleton } from "@/components/page-skeletons";
import { mobilePrimaryActionClass } from "@/components/page-header-utils";
import { formatEmailAddress } from "@/lib/email/address";
import { authFetch } from "@/lib/auth/client";
import { useCurrentUser } from "@/hooks/use-current-user";
import { getAvatarColorStyle } from "@/lib/avatar-colors";
import { ProgressiveAvatarImage } from "@/components/progressive-avatar-image";
import type { CompanyDirectoryEntry } from "@/lib/company/directory";
import { ContactDeleteDialog } from "./contact-delete-dialog";
import { ContactEditDialog } from "./contact-edit-dialog";
import { ContactRow } from "./contact-row";
import { DirectoryEditDialog } from "./directory-edit-dialog";
import { CONTACT_COLUMNS } from "./contacts-page-utils";
import type { ContactListItem } from "./contacts-page-types";
import { fetchContacts } from "./contacts-page-utils";

const SEARCH_DEBOUNCE_MS = 250;

export function ContactsPage() {
	const { t } = useLanguage();
	const queryClient = useQueryClient();
	const { selectedMailbox } = useSelectedMailbox();
	const { openComposer } = useCompose();
	const currentUser = useCurrentUser();
	const canManageDirectory = !!currentUser && (currentUser.isPrimaryAdmin || currentUser.canManageUsers);
	const mailboxId = selectedMailbox?.id ?? "";
	const [input, setInput] = useState("");
	const [query, setQuery] = useState("");
	const [editOpen, setEditOpen] = useState(false);
	const [editing, setEditing] = useState<ContactListItem | null>(null);
	const [deleting, setDeleting] = useState<ContactListItem | null>(null);
	const [editingDir, setEditingDir] = useState<CompanyDirectoryEntry | null>(null);
	const [copiedEmail, setCopiedEmail] = useState<string | null>(null);

	async function copyEmail(email: string) {
		try {
			await navigator.clipboard.writeText(email);
			setCopiedEmail(email);
			setTimeout(() => setCopiedEmail((prev) => (prev === email ? null : prev)), 1500);
		} catch {}
	}

	useEffect(() => {
		const timer = setTimeout(() => setQuery(input.trim()), SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [input]);

	const contacts = useQuery({
		queryKey: ["contacts", mailboxId, query],
		enabled: !!mailboxId,
		queryFn: () => fetchContacts(mailboxId, query),
	});

	const directory = useQuery({
		queryKey: ["company-directory", query],
		queryFn: async () => {
			const params = query ? `?q=${encodeURIComponent(query)}` : "";
			const response = await authFetch(`/api/company-directory${params}`);
			if (!response.ok) return [] as CompanyDirectoryEntry[];
			const data = (await response.json()) as { entries?: CompanyDirectoryEntry[] };
			return (data.entries ?? []).filter((entry) => !entry.disabled);
		},
	});

	function refresh() {
		void queryClient.invalidateQueries({ queryKey: ["contacts", mailboxId] });
		void queryClient.invalidateQueries({ queryKey: ["company-directory"] });
	}

	function openCreate() {
		setEditing(null);
		setEditOpen(true);
	}

	const items = (contacts.data ?? []).filter((item) => !item.id.startsWith("dir:"));
	const directoryItems = directory.data ?? [];

	return (
		<div className="px-6 py-10 lg:px-12">
		<div className="w-full max-w-3xl space-y-6">
			<div className="flex items-center justify-between gap-4">
				<h1 className="text-2xl font-medium md:text-3xl">{t("contacts.title")}</h1>
				<Button type="button" className={mobilePrimaryActionClass} onClick={openCreate} disabled={!mailboxId}>
					<Plus className="h-4 w-4" />
					{t("contacts.add")}
				</Button>
			</div>

			<div className="relative">
				<Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
				<Input
					type="search"
					value={input}
					onChange={(event) => setInput(event.target.value)}
					placeholder={t("contacts.search")}
					aria-label={t("contacts.search")}
					className="bg-white pl-9"
				/>
			</div>

			<section className="space-y-2.5">
				<div className="flex items-center justify-between">
					<h2 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
						Company Directory
					</h2>
					<span className="text-xs text-neutral-500">{directory.isLoading ? "" : `${directoryItems.length}`}</span>
				</div>
			{directory.isLoading ? null : directoryItems.length > 0 ? (
				<div className="space-y-2.5">
					<div className="overflow-hidden rounded-2xl border border-neutral-200/80 bg-white">
						{directoryItems.map((entry) => {
							const createdLabel = new Date(entry.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
							const discordUrl = entry.discordUserId ? `https://discord.com/users/${entry.discordUserId}` : null;
							return (
								<div key={entry.id} className="flex flex-col gap-3 border-b border-neutral-100 px-5 py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between hover:bg-neutral-50">
									<div className="min-w-0 flex items-center gap-3.5">
										<span style={getAvatarColorStyle(entry.email)} className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-semibold">
											{entry.name.charAt(0).toUpperCase()}
											{entry.avatarUrl && <ProgressiveAvatarImage src={entry.avatarUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />}
										</span>
										<div className="min-w-0 space-y-1">
											<div className="flex flex-wrap items-center gap-2">
												<span className="font-semibold text-neutral-900">{entry.name}</span>
												<span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${entry.kind === "department" ? "bg-indigo-100 text-indigo-700" : "bg-blue-100 text-blue-700"}`}>
													{entry.position}
												</span>
												{entry.discordUsername && (
													discordUrl ? (
														<a href={discordUrl} target="_blank" rel="noreferrer" className="inline-flex items-center rounded-full bg-[#5865F2]/10 px-2 py-0.5 text-[11px] font-medium text-[#5865F2] hover:bg-[#5865F2]/20">
															Discord: @{entry.discordUsername}
														</a>
													) : (
														<span className="inline-flex items-center rounded-full bg-[#5865F2]/10 px-2 py-0.5 text-[11px] font-medium text-[#5865F2]">
															Discord: @{entry.discordUsername}
														</span>
													)
												)}
											</div>
											<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-neutral-500">
												<span className="font-mono text-neutral-700">{entry.email}</span>
												{entry.otherEmails.length > 0 && <span>+{entry.otherEmails.join(", ")}</span>}
												<span>Created {createdLabel}</span>
											</div>
										</div>
									</div>
									<div className="flex shrink-0 items-center gap-1.5">
										<Button
											type="button"
											variant="ghost"
											size="sm"
											className="h-7 rounded-lg px-2 text-xs"
											onClick={() => copyEmail(entry.email)}
										>
											{copiedEmail === entry.email ? "Copied" : "Copy"}
										</Button>
										<Button
											type="button"
											variant="outline"
											size="sm"
											className="h-7 rounded-lg px-2.5 text-xs"
											onClick={() => openComposer({ to: [formatEmailAddress(entry.email, entry.name)] })}
										>
											Email
										</Button>
										{canManageDirectory && (
											<Button
												type="button"
												variant="ghost"
												size="sm"
												className="h-7 rounded-lg px-2.5 text-xs"
												onClick={() => setEditingDir(entry)}
											>
												Edit
											</Button>
										)}
									</div>
								</div>
							);
						})}
					</div>
				</div>
			) : (
				<div className="rounded-2xl border border-dashed border-neutral-300 bg-white px-5 py-8 text-center">
					<p className="text-sm font-medium text-neutral-800">No company profiles yet</p>
					<p className="mx-auto mt-1 max-w-md text-xs leading-5 text-neutral-500">Staff profiles and department inboxes from Admin show up here for everyone, with position and Discord.</p>
				</div>
			)}
			</section>

			<section className="space-y-3">
				<h2 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Personal Contacts</h2>
				{contacts.isLoading && <SectionRowSkeleton />}
				{contacts.isError && (
					<p role="alert" className="rounded-2xl bg-white px-5 py-4 text-sm text-red-600">
						{t("contacts.loadFailed")}
					</p>
				)}
				{!contacts.isLoading && !contacts.isError && items.length === 0 && (
					<div className="flex flex-col items-center gap-2 rounded-2xl bg-white px-5 py-12 text-center">
						<UsersRound className="h-8 w-8 text-neutral-300" />
						<p className="text-sm font-medium text-neutral-700">
							{query ? t("contacts.emptySearch") : t("contacts.empty")}
						</p>
						{!query && <p className="text-xs text-neutral-500">{t("contacts.emptyHint")}</p>}
					</div>
				)}
				{items.length > 0 && (
					<List>
						<div className={`${CONTACT_COLUMNS} bg-white px-5 py-3 text-xs font-medium uppercase text-neutral-500`}>
							<span className="w-10" />
							<span>{t("common.name")}</span>
							<span className="hidden md:block">{t("contact.lastSeen")}</span>
							<span className="w-[7.5rem]" />
						</div>
						{items.map((contact) => (
							<ContactRow
								key={contact.id}
								mailboxId={mailboxId}
								contact={contact}
								onEmail={(item) => openComposer({ to: [formatEmailAddress(item.email, item.displayName)] })}
								onEdit={(item) => {
									setEditing(item);
									setEditOpen(true);
								}}
								onDelete={setDeleting}
							/>
						))}
					</List>
				)}
			</section>
		</div>

			<ContactEditDialog
				mailboxId={mailboxId}
				contact={editing}
				open={editOpen}
				onOpenChange={setEditOpen}
				onSaved={refresh}
			/>
			<ContactDeleteDialog
				mailboxId={mailboxId}
				contact={deleting}
				onOpenChange={(open) => {
					if (!open) setDeleting(null);
				}}
				onDeleted={refresh}
			/>
			<DirectoryEditDialog
				entry={editingDir}
				onClose={() => setEditingDir(null)}
				onSaved={refresh}
			/>
		</div>
	);
}
