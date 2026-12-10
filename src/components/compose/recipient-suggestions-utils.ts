import { authFetch } from "@/lib/auth/client";
import { formatEmailAddress, getEmailAddress } from "@/lib/email/address";
import type { ContactSuggestion, ContactSuggestionsResponse } from "./recipient-suggestions-types";

export const CONTACT_SUGGESTIONS_LIMIT = 8;

export async function fetchContactSuggestions(
	mailboxId: string,
	query: string,
): Promise<ContactSuggestion[]> {
	const params = new URLSearchParams({
		mailboxId,
		q: query,
		limit: String(CONTACT_SUGGESTIONS_LIMIT),
	});
	const [response, directory] = await Promise.all([
		authFetch(`/api/contacts?${params.toString()}`),
		authFetch(`/api/company-directory?q=${encodeURIComponent(query)}`),
	]);
	if (!response.ok) return [];
	const data = (await response.json()) as ContactSuggestionsResponse;
	const contacts = data.contacts ?? [];
	if (!directory.ok) return contacts;
	const entries = ((await directory.json()) as { entries?: { email: string; name: string; position?: string; disabled?: boolean }[] }).entries ?? [];
	const seen = new Set(contacts.map((contact) => contact.email.toLowerCase()));
	const coworkers = entries
		.filter((entry) => !entry.disabled && entry.email && !seen.has(entry.email.toLowerCase()))
		.map((entry) => ({
			email: entry.email,
			displayName: entry.position ? `${entry.name} (${entry.position})` : entry.name,
			hasAvatar: false,
			blocked: false,
		}));
	return [...contacts, ...coworkers].slice(0, CONTACT_SUGGESTIONS_LIMIT);
}

/**
 * Suggestions worth showing for the current draft. Blocked contacts and
 * addresses already in the chips never appear; the list stays in server order,
 * which is alphabetical.
 */
export function filterContactSuggestions(
	suggestions: ContactSuggestion[],
	selected: string[],
): ContactSuggestion[] {
	const picked = new Set(selected.map((entry) => getEmailAddress(entry).toLowerCase()));
	const seen = new Set<string>();
	return suggestions.filter((suggestion) => {
		const email = suggestion.email.toLowerCase();
		if (suggestion.blocked || picked.has(email) || seen.has(email)) return false;
		seen.add(email);
		return true;
	});
}

/** What picking a suggestion puts into the chip list: `"Name" <email>` or the bare address. */
export function formatContactSuggestion(suggestion: ContactSuggestion): string {
	return formatEmailAddress(suggestion.email, suggestion.displayName);
}
