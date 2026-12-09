import type { Account } from "./types";
import type { CompanyDirectoryEntry } from "@/lib/company/directory";

export type AccountsTableProps = {
	accounts: Account[];
	currentUserId?: string;
	isPrimaryAdmin: boolean;
	loading: boolean;
	selected: Set<string>;
	onSelectedChange: (selected: Set<string>) => void;
	onDeleteSelected: () => void;
	onRestore: (account: Account) => void;
	restoringId: string | null;
	onMintFlectarKey?: (account: Account) => void;
	mintingId?: string | null;
	onEditDirectory?: (account: Account) => void;
	directoryById?: Record<string, CompanyDirectoryEntry>;
};

export type DeleteAccountsDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	accounts: Account[];
	candidates: Account[];
	onDeleted: () => void;
};
