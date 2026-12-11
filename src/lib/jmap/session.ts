import {
	CAPABILITY_CORE,
	CAPABILITY_FILENODE,
	CAPABILITY_MAIL,
	CAPABILITY_PRINCIPALS,
	CAPABILITY_QUOTA,
	CAPABILITY_SUBMISSION,
	LIMITS,
} from "./constants";
import { sharedDriveAccountId } from "./ids";
import type { JmapContext } from "./types";

const FILENODE_CAPABILITY_BASE = {
	maxSizeFileNodeName: 255,
	maxFileNodeDepth: 64,
	forbiddenNameChars: "/\\",
	forbiddenNodeNames: [".", ".."],
	fileNodeQuerySortOptions: ["name", "size", "nodeType", "modified", "created"],
};

/** The Session object (RFC 8620 §2). Exposes the user's mail account and Webmail Drive storage. */
export function buildSession(ctx: JmapContext, sessionState: string, options: { driveEnabled?: boolean } = {}) {
	const base = `${ctx.origin}/jmap`;
	const driveEnabled = options.driveEnabled !== false;
	const sharedAccountId = sharedDriveAccountId(ctx.accountId);

	const capabilities: Record<string, unknown> = {
		[CAPABILITY_CORE]: {
			maxSizeUpload: LIMITS.maxSizeUpload,
			maxConcurrentUpload: 4,
			maxSizeRequest: LIMITS.maxSizeRequest,
			maxConcurrentRequests: 4,
			maxCallsInRequest: LIMITS.maxCallsInRequest,
			maxObjectsInGet: LIMITS.maxObjectsInGet,
			maxObjectsInSet: LIMITS.maxObjectsInSet,
			collationAlgorithms: ["i;ascii-casemap", "i;unicode-casemap"],
		},
		[CAPABILITY_MAIL]: {},
		[CAPABILITY_SUBMISSION]: {},
	};
	const personalAccountCapabilities: Record<string, unknown> = {
		[CAPABILITY_MAIL]: {
			maxMailboxesPerEmail: 1,
			maxMailboxDepth: 2,
			maxSizeMailboxName: 80,
			maxSizeAttachmentsPerEmail: LIMITS.maxSizeAttachmentsPerEmail,
			emailQuerySortOptions: ["receivedAt", "sentAt", "subject", "from", "size", "hasKeyword"],
			mayCreateTopLevelMailbox: false,
		},
		[CAPABILITY_SUBMISSION]: {
			maxDelayedSend: 0,
			submissionExtensions: {},
		},
	};
	const accounts: Record<string, unknown> = {
		[ctx.accountId]: {
			name: ctx.auth.email,
			isPersonal: true,
			isReadOnly: false,
			accountCapabilities: personalAccountCapabilities,
		},
	};
	const primaryAccounts: Record<string, string> = {
		[CAPABILITY_MAIL]: ctx.accountId,
		[CAPABILITY_SUBMISSION]: ctx.accountId,
	};

	if (driveEnabled) {
		capabilities[CAPABILITY_FILENODE] = {};
		capabilities[CAPABILITY_QUOTA] = {};
		capabilities[CAPABILITY_PRINCIPALS] = {};

		personalAccountCapabilities[CAPABILITY_FILENODE] = {
			...FILENODE_CAPABILITY_BASE,
			mayCreateTopLevelFileNode: true,
		};
		personalAccountCapabilities[CAPABILITY_QUOTA] = {};
		personalAccountCapabilities[CAPABILITY_PRINCIPALS] = {
			currentUserPrincipalId: ctx.auth.userId,
		};

		accounts[sharedAccountId] = {
			name: "Shared with me",
			isPersonal: false,
			isReadOnly: false,
			accountCapabilities: {
				[CAPABILITY_FILENODE]: {
					...FILENODE_CAPABILITY_BASE,
					mayCreateTopLevelFileNode: false,
				},
			},
		};

		primaryAccounts[CAPABILITY_FILENODE] = ctx.accountId;
		primaryAccounts[CAPABILITY_QUOTA] = ctx.accountId;
		primaryAccounts[CAPABILITY_PRINCIPALS] = ctx.accountId;
	}

	return {
		capabilities,
		accounts,
		primaryAccounts,
		username: ctx.auth.email,
		apiUrl: `${base}/api`,
		downloadUrl: `${base}/download/{accountId}/{blobId}/{name}?type={type}`,
		uploadUrl: `${base}/upload/{accountId}`,
		eventSourceUrl: `${base}/eventsource?types={types}&closeafter={closeafter}&ping={ping}`,
		state: sessionState,
	};
}
