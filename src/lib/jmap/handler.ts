import { getDb } from "@/db";
import { authenticateApiRequest, hasScope } from "@/lib/api/key-auth";
import { allowAppPasswordGuess, basicPassword } from "@/lib/auth/app-passwords";
import {
	authenticateClientAccountPassword,
	isClientAccountPasswordCached,
	parseBasicCredentials,
} from "@/lib/auth/client-password-auth";
import { LIMITS } from "./constants";
import { corsHeaders, JmapError, problemResponse } from "./errors";
import { readBlob, storeUpload } from "./blobs";
import { getFileNodeState, isUserDriveEnabled, isValidFileNodeAccountId } from "./filenodes";
import { sharedDriveAccountId } from "./ids";
import { parsePingSeconds, tryDecodeURIComponent } from "./request-utils";
import { processRequest, sessionState, validateRequest } from "./processor";
import { publicJmapOrigin } from "./public-origin";
import { buildSession } from "./session";
import { getEmailState, getMailboxState } from "./state";
import type { JmapContext } from "./types";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders() };

/**
 * Entry point for every /jmap/* path and /.well-known/jmap. Returns null for
 * paths it does not own so the caller can fall through.
 */
export async function handleJmapRequest(request: Request, env: CloudflareEnv): Promise<Response | null> {
	const url = new URL(request.url);
	let path = url.pathname;

	if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
	if (path === "/.well-known/jmap") {
		// Answer in place when credentials are present: iOS (CFNetwork) drops the Authorization header when
		// following a redirect, so a 301 to /jmap/session reaches us unauthenticated and the client sees 401.
		if (!request.headers.get("Authorization")) return Response.redirect(`${publicJmapOrigin(request, env.APP_URL)}/jmap/session`, 301);
		path = "/jmap/session";
	}
	if (!path.startsWith("/jmap/")) return null;

	// Basic carries either an app password/API key or the user's regular mail password.
	// Recently verified credentials skip spending the guess budget.
	const basic = basicPassword(request);
	const basicCreds = parseBasicCredentials(request);
	if (basic !== null) {
		const cachedAccount = basicCreds?.username.includes("@")
			? await isClientAccountPasswordCached(basicCreds.username, basicCreds.password)
			: false;
		if (!cachedAccount && !(await allowAppPasswordGuess(env, request, basic))) {
			return new Response(JSON.stringify({ error: "Too many attempts" }), { status: 429, headers: { ...JSON_HEADERS, "Retry-After": "60" } });
		}
	}
	let auth = await authenticateApiRequest(env, request, "jmap");
	if (!auth && basicCreds && basicCreds.username.includes("@") && basicCreds.password) {
		auth = await authenticateClientAccountPassword(env, {
			email: basicCreds.username,
			password: basicCreds.password,
		});
	}
	if (!auth) {
		return new Response(JSON.stringify({ error: "Unauthorized" }), {
			status: 401,
			headers: { ...JSON_HEADERS, "WWW-Authenticate": 'Basic realm="ClipSync Mail JMAP", Bearer' },
		});
	}
	if (!hasScope(auth.scopes, "jmap")) {
		return new Response(JSON.stringify({ error: "This API key does not have the jmap scope" }), { status: 403, headers: JSON_HEADERS });
	}
	const ctx: JmapContext = { env, db: getDb(env), auth, accountId: auth.userId, origin: publicJmapOrigin(request, env.APP_URL), createdIds: {} };

	if (path === "/jmap/session" && request.method === "GET") {
		const [state, driveEnabled] = await Promise.all([sessionState(ctx), isUserDriveEnabled(ctx)]);
		return new Response(JSON.stringify(buildSession(ctx, state, { driveEnabled })), { headers: JSON_HEADERS });
	}

	if (path === "/jmap/api" && request.method === "POST") {
		const length = Number(request.headers.get("content-length") ?? 0);
		if (length > LIMITS.maxSizeRequest) return problemResponse("limit", 400, "Request too large", { limit: "maxSizeRequest" });
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return problemResponse("notJSON", 400, "Body is not valid JSON");
		}
		try {
			const response = await processRequest(ctx, validateRequest(body));
			return new Response(JSON.stringify(response), { headers: JSON_HEADERS });
		} catch (error) {
			if (error instanceof JmapError) return problemResponse(error.type, 400, error.message, error.extra);
			throw error;
		}
	}

	const download = path.match(/^\/jmap\/download\/([^/]+)\/([^/]+)\/(.*)$/);
	if (download && request.method === "GET") {
		const [, accountId, blobId, rawName] = download;
		const decodedAccountId = tryDecodeURIComponent(accountId);
		const decodedBlobId = tryDecodeURIComponent(blobId);
		const decodedName = tryDecodeURIComponent(rawName);
		if (decodedAccountId === null || decodedBlobId === null || decodedName === null) return new Response("Bad request", { status: 400, headers: corsHeaders() });
		if (!isValidFileNodeAccountId(ctx, decodedAccountId)) return new Response("Not found", { status: 404, headers: corsHeaders() });
		const blob = await readBlob(ctx, decodedBlobId);
		if (!blob) return new Response("Not found", { status: 404, headers: corsHeaders() });
		const name = decodedName || blob.name || "blob";
		const type = url.searchParams.get("type") || blob.type;
		return new Response(blob.body, {
			headers: {
				"Content-Type": type,
				"Content-Length": String(blob.size),
				"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
				"Cache-Control": "private, max-age=3600",
				"Content-Security-Policy": "default-src 'none'; sandbox",
				"X-Content-Type-Options": "nosniff",
				...corsHeaders(),
			},
		});
	}

	const upload = path.match(/^\/jmap\/upload\/([^/]+)$/);
	if (upload && request.method === "POST") {
		const uploadAccountId = tryDecodeURIComponent(upload[1]);
		if (uploadAccountId === null || !isValidFileNodeAccountId(ctx, uploadAccountId)) return problemResponse("accountNotFound", 404, "Unknown account");
		const type = request.headers.get("content-type") || "application/octet-stream";
		const disposition = request.headers.get("content-disposition") ?? "";
		const name = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1] ?? null;
		const stored = await storeUpload(ctx, await request.arrayBuffer(), type, name ? (tryDecodeURIComponent(name) ?? name) : null, uploadAccountId);
		if (!stored) return problemResponse("limit", 413, "Upload too large", { limit: "maxSizeUpload" });
		return new Response(JSON.stringify(stored), { status: 201, headers: JSON_HEADERS });
	}

	if (path === "/jmap/eventsource" && request.method === "GET") {
		return eventSource(ctx, url);
	}

	return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: JSON_HEADERS });
}

/**
 * Server-sent events. Mailflare has no per-account change log, so the stream
 * sends the current states on connect and again whenever they move, polling
 * every `ping` seconds (default 30, minimum 10) until the client leaves.
 */
function eventSource(ctx: JmapContext, url: URL): Response {
	const ping = parsePingSeconds(url.searchParams.get("ping"));
	const closeAfter = url.searchParams.get("closeafter") === "state";
	const rawTypes = (url.searchParams.get("types") ?? "*").trim();
	const typeList = rawTypes === "*" || !rawTypes
		? null
		: new Set(rawTypes.split(",").map((entry) => entry.trim()).filter(Boolean));
	const wantsMail = typeList === null || typeList.has("Email") || typeList.has("Mailbox") || typeList.has("Thread");
	const wantsFileNode = typeList === null || typeList.has("FileNode");
	const sharedAccountId = sharedDriveAccountId(ctx.accountId);
	const encoder = new TextEncoder();
	let lastMail = "";
	let lastPersonalFiles: string | null = null;
	let lastSharedFiles: string | null = null;
	let initialized = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let stopped = false;

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const emit = async () => {
				// Use a fresh unmemoized context each tick so state checks never reuse stale reads.
				const tickCtx: JmapContext = { ...ctx, memo: null };
				const changed: Record<string, Record<string, string>> = {};

				if (wantsMail) {
					const email = await getEmailState(tickCtx);
					const mailbox = await getMailboxState(tickCtx, email);
					if (stopped) return;
					const mailState = `${mailbox}|${email}`;
					if (mailState !== lastMail) {
						lastMail = mailState;
						changed[ctx.accountId] = { ...(changed[ctx.accountId] ?? {}), Mailbox: mailbox, Email: email, Thread: email };
					}
				}

				if (wantsFileNode && (await isUserDriveEnabled(tickCtx))) {
					const [personalFiles, sharedFiles] = await Promise.all([
						getFileNodeState(tickCtx, ctx.accountId),
						getFileNodeState(tickCtx, sharedAccountId),
					]);
					if (stopped) return;
					// For FileNode-only listeners (which pass closeafter=state), establish the baseline
					// on connect and only emit StateChange when Drive actually changes so clients do not busy-loop.
					if (!initialized && !wantsMail) {
						lastPersonalFiles = personalFiles;
						lastSharedFiles = sharedFiles;
					} else {
						if (personalFiles !== lastPersonalFiles) {
							lastPersonalFiles = personalFiles;
							changed[ctx.accountId] = { ...(changed[ctx.accountId] ?? {}), FileNode: personalFiles };
						}
						if (sharedFiles !== lastSharedFiles) {
							lastSharedFiles = sharedFiles;
							changed[sharedAccountId] = { ...(changed[sharedAccountId] ?? {}), FileNode: sharedFiles };
						}
					}
				}

				initialized = true;
				if (stopped) return;
				if (Object.keys(changed).length === 0) {
					controller.enqueue(encoder.encode(`event: ping\ndata: {"interval": ${ping}}\n\n`));
				} else {
					controller.enqueue(encoder.encode(`event: state\ndata: ${JSON.stringify({ "@type": "StateChange", changed })}\n\n`));
					if (closeAfter) {
						stopped = true;
						controller.close();
					}
				}
				if (!stopped) timer = setTimeout(() => void emit().catch(() => { stopped = true; }), ping * 1000);
			};
			await emit();
		},
		cancel() {
			stopped = true;
			if (timer) clearTimeout(timer);
		},
	});
	return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", ...corsHeaders() } });
}
