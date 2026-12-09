"use client";

import { useState } from "react";
import { authFetch } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { CompanyDirectoryEntry } from "@/lib/company/directory";

export function DirectoryEditDialog({
	entry,
	onClose,
	onSaved,
}: {
	entry: CompanyDirectoryEntry | null;
	onClose: () => void;
	onSaved: () => void;
}) {
	const [position, setPosition] = useState(entry?.position ?? "");
	const [discordUsername, setDiscordUsername] = useState(entry?.discordUsername ?? "");
	const [discordUserId, setDiscordUserId] = useState(entry?.discordUserId ?? "");
	const [createdDate, setCreatedDate] = useState(entry?.createdAt ? entry.createdAt.slice(0, 10) : "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [lastEntryId, setLastEntryId] = useState<string | null>(entry?.id ?? null);

	if ((entry?.id ?? null) !== lastEntryId) {
		setLastEntryId(entry?.id ?? null);
		setPosition(entry?.position ?? "");
		setDiscordUsername(entry?.discordUsername ?? "");
		setDiscordUserId(entry?.discordUserId ?? "");
		setCreatedDate(entry?.createdAt ? entry.createdAt.slice(0, 10) : "");
		setError(null);
	}

	async function handleSave(event: React.FormEvent) {
		event.preventDefault();
		if (!entry) return;
		setSaving(true);
		setError(null);
		try {
			const response = await authFetch("/api/company-directory", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					entryId: entry.id,
					position: position.trim(),
					discordUsername: discordUsername.trim(),
					discordUserId: discordUserId.trim(),
					createdAtOverride: createdDate ? new Date(`${createdDate}T00:00:00.000Z`).toISOString() : "",
				}),
			});
			const data = (await response.json()) as { error?: string };
			if (!response.ok) throw new Error(data.error ?? "Failed to update directory profile");
			onSaved();
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update directory profile");
		} finally {
			setSaving(false);
		}
	}

	return (
		<Dialog open={!!entry} onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogContent className="w-[min(480px,calc(100vw-32px))]">
				<DialogHeader>
					<DialogTitle>Edit Company Profile</DialogTitle>
					<DialogDescription>
						{entry ? `Manage directory details for ${entry.name} (${entry.email}). Visible in everyone's Contacts.` : ""}
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={handleSave} className="space-y-4">
					<fieldset disabled={saving} className="space-y-3.5">
						<div className="space-y-1.5">
							<Label htmlFor="dir-position">Position / Title</Label>
							<Input
								id="dir-position"
								value={position}
								onChange={(e) => setPosition(e.target.value)}
								placeholder="e.g. Founder & CEO, Lead Developer, HR Department"
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="dir-discord-user">Discord Username</Label>
							<Input
								id="dir-discord-user"
								value={discordUsername}
								onChange={(e) => setDiscordUsername(e.target.value)}
								placeholder="e.g. themich"
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="dir-discord-id">Discord User ID (for clickable profile link)</Label>
							<Input
								id="dir-discord-id"
								value={discordUserId}
								onChange={(e) => setDiscordUserId(e.target.value)}
								placeholder="e.g. 123456789012345678"
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="dir-created">Creation / Joined Date</Label>
							<Input
								id="dir-created"
								type="date"
								value={createdDate}
								onChange={(e) => setCreatedDate(e.target.value)}
							/>
						</div>
						{error && <p role="alert" className="text-xs text-red-600">{error}</p>}
						<div className="flex justify-end gap-2 pt-1">
							<Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
							<Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save Profile"}</Button>
						</div>
					</fieldset>
				</form>
			</DialogContent>
		</Dialog>
	);
}
