import { createServer as createNetServer, type Socket } from "node:net";
import { createServer as createTlsServer, createSecureContext, TLSSocket } from "node:tls";
import type { MailClientAccount } from "@/lib/mail/client-types";

const MAX_CONNECTIONS = 100;
const MAX_LITERAL = 26 * 1024 * 1024;
const LINE_LIMIT = 16 * 1024;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type ImapMessage = {
	uid: number;
	id: string;
	writable: boolean;
	flags: string[];
	date: Date;
	subject: string | null;
	from: string | null;
	to: string | null;
	cc: string | null;
	text: string | null;
	messageId: string | null;
	inReplyTo: string | null;
	raw: () => Promise<Uint8Array>;
};

export type ImapBackend = {
	authenticate(username: string, password: string, ip: string): Promise<MailClientAccount | null>;
	list(account: MailClientAccount): Promise<Array<{ name: string; attributes: string[] }>>;
	open(account: MailClientAccount, mailbox: string): Promise<{ uidValidity: number; uidNext: number; writable: boolean; messages: ImapMessage[] } | null>;
	storeFlags(account: MailClientAccount, id: string, flags: { seen: boolean; flagged: boolean }): Promise<boolean>;
	expunge(account: MailClientAccount, mailbox: string, ids: string[]): Promise<string[]>;
	append(account: MailClientAccount, mailbox: string, raw: Uint8Array, flags: string[]): Promise<number | null>;
};

export type ImapTlsMaterial = { key: Buffer; cert: Buffer };

type Selected = {
	name: string;
	readOnly: boolean;
	writable: boolean;
	uidValidity: number;
	uidNext: number;
	messages: ImapMessage[];
};

const failures = new Map<string, { count: number; at: number }>();
const IMAP_GUESS_WINDOW_MS = 15 * 60 * 1000;
const IMAP_GUESS_LIMIT = 30;

/** The lockout bucket. The Railway proxy shares one address, so this is the account, not the socket. */
export function imapGuessKey(username: string): string {
	return username.trim().toLowerCase();
}

export function tooManyImapGuesses(username: string, now = Date.now()): boolean {
	const row = failures.get(imapGuessKey(username));
	if (!row || now - row.at > IMAP_GUESS_WINDOW_MS) return false;
	return row.count >= IMAP_GUESS_LIMIT;
}

export function noteImapFailure(username: string, now = Date.now()): void {
	const key = imapGuessKey(username);
	const row = failures.get(key);
	if (!row || now - row.at > IMAP_GUESS_WINDOW_MS) failures.set(key, { count: 1, at: now });
	else failures.set(key, { count: row.count + 1, at: row.at });
}

export function noteImapSuccess(username: string): void {
	failures.delete(imapGuessKey(username));
}

export function resetImapGuesses(): void {
	failures.clear();
}

export function imapQuote(value: string): string {
	return `"${value.replace(/[\r\n\0]/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function formatInternalDate(date: Date): string {
	const day = String(date.getUTCDate()).padStart(2, "0");
	const hours = String(date.getUTCHours()).padStart(2, "0");
	const minutes = String(date.getUTCMinutes()).padStart(2, "0");
	const seconds = String(date.getUTCSeconds()).padStart(2, "0");
	return `${day}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()} ${hours}:${minutes}:${seconds} +0000`;
}

function oneAddress(value: string): string {
	const named = value.match(/^(?:"?([^"<]*)"?\s*)?<([^>]+)>$/);
	const email = (named?.[2] ?? value).trim();
	const display = named?.[1]?.trim() || "";
	const at = email.lastIndexOf("@");
	const mailbox = at >= 0 ? email.slice(0, at) : email;
	const host = at >= 0 ? email.slice(at + 1) : "";
	if (!mailbox) return "";
	return `(${display ? imapQuote(display) : "NIL"} NIL ${imapQuote(mailbox)} ${host ? imapQuote(host) : "NIL"})`;
}

function addressList(value: string | null): string {
	if (!value?.trim()) return "NIL";
	const parts = value.split(",").map((part) => oneAddress(part.trim())).filter(Boolean);
	return parts.length ? `(${parts.join("")})` : "NIL";
}

function capability(secure: boolean): string {
	if (!secure) return "IMAP4rev1 STARTTLS LOGINDISABLED";
	return "IMAP4rev1 LITERAL+ SASL-IR AUTH=PLAIN AUTH=LOGIN ENABLE UTF8=ACCEPT";
}

function parseSequence(spec: string, messages: ImapMessage[], byUid: boolean): number[] {
	const indexes: number[] = [];
	const max = messages.length;
	if (!spec || spec === "" || max === 0) return indexes;
	for (const part of spec.split(",")) {
		const piece = part.trim();
		if (!piece) continue;
		const [startRaw, endRaw] = piece.split(":");
		const bound = (token: string, end: boolean): number => {
			if (token === "*") return end ? max : 1;
			const number = Number(token);
			if (!Number.isInteger(number) || number < 1) return end ? max : 1;
			if (!byUid) return Math.min(number, max);
			if (end) {
				let last = 0;
				messages.forEach((message, index) => {
					if (message.uid <= number) last = index + 1;
				});
				return last;
			}
			const first = messages.findIndex((message) => message.uid >= number);
			return first < 0 ? max + 1 : first + 1;
		};
		const start = bound(startRaw, false);
		const end = endRaw === undefined ? start : bound(endRaw, true);
		const from = Math.min(start, end);
		const to = Math.max(start, end);
		for (let seq = from; seq <= to; seq += 1) {
			if (seq >= 1 && seq <= max && !indexes.includes(seq)) indexes.push(seq);
		}
	}
	return indexes;
}

function headerBlock(raw: Uint8Array): { headers: string; body: Uint8Array } {
	const text = Buffer.from(raw).toString("latin1");
	const match = text.match(/\r?\n\r?\n/);
	const end = match ? (match.index ?? 0) + match[0].length : text.length;
	return { headers: text.slice(0, end).replace(/\n/g, "\r\n").replace(/\r\r\n/g, "\r\n"), body: raw.subarray(Buffer.byteLength(text.slice(0, end), "latin1")) };
}

function headerFields(headers: string, names: string[]): Uint8Array {
	const wanted = new Set(names.map((name) => name.toLowerCase()));
	const lines = headers.replace(/\r\n[\t ]+/g, " ").split(/\r?\n/);
	const kept = lines.filter((line) => {
		const name = line.split(":")[0]?.trim().toLowerCase();
		return !!name && wanted.has(name);
	});
	return Buffer.from(`${kept.join("\r\n")}${kept.length ? "\r\n" : ""}\r\n`, "utf8");
}

function sectionBytes(raw: Uint8Array, section: string): Uint8Array {
	const name = section.toUpperCase();
	if (name === "" || name === "[]") return raw;
	const { headers, body } = headerBlock(raw);
	if (name === "HEADER" || name === "HEADER.PEEK") return Buffer.from(headers, "latin1");
	if (name === "TEXT") return body;
	const fields = name.match(/^HEADER\.FIELDS(?:\.NOT)?\s*\(([^)]*)\)$/);
	if (fields && !name.includes(".NOT")) return headerFields(headers, fields[1].split(/\s+/).filter(Boolean));
	return body;
}

type Pending =
	| { kind: "plain" | "login-user" | "login-pass"; tag: string; username?: string }
	| { kind: "idle"; tag: string };

/**
 * Speak IMAP4rev1 on one socket. `secure` means the bytes are already inside TLS
 * (implicit TLS, or the test harness). A clear socket with `tls` accepts STARTTLS
 * and refuses LOGIN until then.
 */
export function serveImapConnection(
	socket: Socket,
	backend: ImapBackend,
	options: { secure?: boolean; tls?: ImapTlsMaterial | null } = {},
): void {
	let active: Socket = socket;
	let secure = options.secure === true;
	let account: MailClientAccount | null = null;
	let selected: Selected | null = null;
	let pending: Pending | null = null;
	let buffer = Buffer.alloc(0);
	let literal: { remaining: number; chunks: Buffer[]; prefix: string } | null = null;
	let chain = Promise.resolve();
	const ip = socket.remoteAddress ?? "";

	const send = (data: string | Uint8Array) => {
		if (!active.destroyed) active.write(data);
	};
	const done = (tag: string, text: string) => send(`${tag} ${text}\r\n`);

	const onLine = (line: string, literalBytes: Buffer | null) => {
		chain = chain.then(() => handleLine(line, literalBytes)).catch((error) => {
			console.error("IMAP command failed", error);
			send("* BYE Server error\r\n");
			active.destroy();
		});
	};

	const onData = (chunk: Buffer) => {
		buffer = Buffer.concat([buffer, chunk]);
		if (buffer.length > MAX_LITERAL + LINE_LIMIT) {
			send("* BYE Line too long\r\n");
			active.destroy();
			return;
		}
		pump();
	};

	let heldLiteral: { body: Buffer; prefix: string } | null = null;

	function pump() {
		for (;;) {
			if (literal) {
				const take = Math.min(literal.remaining, buffer.length);
				if (take > 0) {
					literal.chunks.push(buffer.subarray(0, take));
					buffer = buffer.subarray(take);
					literal.remaining -= take;
				}
				if (literal.remaining > 0) return;
				heldLiteral = { body: Buffer.concat(literal.chunks), prefix: literal.prefix };
				literal = null;
			}
			if (heldLiteral) {
				const end = buffer.indexOf(0x0a);
				if (end < 0) return;
				const rest = buffer.subarray(0, end).toString("utf8").replace(/\r$/, "");
				buffer = buffer.subarray(end + 1);
				const body = heldLiteral.body;
				const prefix = heldLiteral.prefix;
				heldLiteral = null;
				onLine(`${prefix}${rest}`, body);
				continue;
			}
			const end = buffer.indexOf(0x0a);
			if (end < 0) {
				if (buffer.length > LINE_LIMIT) {
					send("* BYE Line too long\r\n");
					active.destroy();
				}
				return;
			}
			const line = buffer.subarray(0, end).toString("utf8").replace(/\r$/, "");
			buffer = buffer.subarray(end + 1);
			const marker = line.match(/\{(\d+)(\+)?\}$/);
			if (marker) {
				const size = Number(marker[1]);
				if (size > MAX_LITERAL) {
					send("* BAD Literal too large\r\n");
					active.destroy();
					return;
				}
				if (!marker[2]) send("+ go ahead\r\n");
				literal = { remaining: size, chunks: [], prefix: line };
				continue;
			}
			onLine(line, null);
		}
	}

	async function handleLine(line: string, literalBytes: Buffer | null) {
		if (pending?.kind === "idle") {
			if (line.trim().toUpperCase() === "DONE") {
				const tag = pending.tag;
				pending = null;
				done(tag, "OK IDLE completed");
			}
			return;
		}
		if (pending?.kind === "plain" || pending?.kind === "login-user" || pending?.kind === "login-pass") {
			if (line.trim() === "*") {
				const tag = pending.tag;
				pending = null;
				done(tag, "BAD AUTHENTICATE aborted");
				return;
			}
			await continueAuth(pending, line);
			return;
		}
		const trimmed = line.trim();
		if (!trimmed) return;
		const space = trimmed.indexOf(" ");
		const tag = space < 0 ? trimmed : trimmed.slice(0, space);
		const after = space < 0 ? "" : trimmed.slice(space + 1).trim();
		const verbSpace = after.indexOf(" ");
		const verb = (verbSpace < 0 ? after : after.slice(0, verbSpace)).toUpperCase();
		const rest = verbSpace < 0 ? "" : after.slice(verbSpace + 1);
		if (!verb) {
			done(tag, "BAD Empty command");
			return;
		}
		await command(tag, verb, rest, literalBytes);
	}

	async function continueAuth(state: Pending, line: string) {
		if (state.kind === "login-user") {
			pending = { kind: "login-pass", tag: state.tag, username: decode64(line) };
			send(`+ ${Buffer.from("Password:").toString("base64")}\r\n`);
			return;
		}
		const username = state.kind === "login-pass" ? state.username ?? "" : "";
		const password = state.kind === "plain" ? "" : decode64(line);
		pending = null;
		if (state.kind === "plain") {
			const decoded = decode64(line);
			const parts = decoded.split("\0");
			const user = parts.length >= 3 ? parts[1] : parts[0] ?? "";
			const secret = parts.length >= 3 ? parts.slice(2).join("\0") : parts[1] ?? "";
			await login(state.tag, user, secret);
			return;
		}
		await login(state.tag, username, password);
	}

	async function login(tag: string, username: string, password: string) {
		if (!secure) {
			done(tag, "NO [PRIVACYREQUIRED] Log in over TLS");
			return;
		}
		if (tooManyImapGuesses(username)) {
			done(tag, "NO [UNAVAILABLE] Too many attempts");
			return;
		}
		const found = await backend.authenticate(username, password, ip);
		if (!found || found.email.toLowerCase() !== username.trim().toLowerCase()) {
			noteImapFailure(username);
			done(tag, "NO [AUTHENTICATIONFAILED] Invalid credentials");
			return;
		}
		noteImapSuccess(username);
		account = found;
		selected = null;
		done(tag, `OK [CAPABILITY ${capability(true)}] LOGIN completed`);
	}

	async function command(tag: string, verb: string, rest: string, literalBytes: Buffer | null) {
		if (verb === "CAPABILITY") {
			send(`* CAPABILITY ${capability(secure)}\r\n`);
			done(tag, "OK CAPABILITY completed");
			return;
		}
		if (verb === "NOOP" || verb === "CHECK" || verb === "ENABLE" || verb === "ID") {
			done(tag, `OK ${verb} completed`);
			return;
		}
		if (verb === "LOGOUT") {
			send("* BYE Logging out\r\n");
			done(tag, "OK LOGOUT completed");
			active.end();
			return;
		}
		if (verb === "STARTTLS") {
			if (secure || !options.tls) {
				done(tag, "BAD TLS is not available");
				return;
			}
			done(tag, "OK Begin TLS negotiation");
			active.removeListener("data", onData);
			active.setTimeout(0);
			if (buffer.length) active.unshift(buffer);
			buffer = Buffer.alloc(0);
			const secureSocket = new TLSSocket(active, { isServer: true, secureContext: createSecureContext(options.tls) });
			await new Promise<void>((resolve, reject) => {
				secureSocket.once("secure", () => resolve());
				secureSocket.once("error", reject);
			});
			active = secureSocket;
			secure = true;
			active.on("data", onData);
			active.setTimeout(10 * 60 * 1000);
			return;
		}
		if (verb === "LOGIN") {
			const parsed = parseLogin(rest);
			if (!parsed) {
				done(tag, "BAD LOGIN syntax");
				return;
			}
			await login(tag, parsed.username, parsed.password);
			return;
		}
		if (verb === "AUTHENTICATE") {
			if (!secure) {
				done(tag, "NO [PRIVACYREQUIRED] Log in over TLS");
				return;
			}
			const [method, initial] = rest.split(/\s+/, 2);
			const name = method?.toUpperCase();
			if (name === "PLAIN") {
				if (initial) {
					pending = { kind: "plain", tag };
					await continueAuth(pending, initial);
					pending = null;
				} else {
					pending = { kind: "plain", tag };
					send("+ \r\n");
				}
				return;
			}
			if (name === "LOGIN") {
				pending = { kind: "login-user", tag };
				send(`+ ${Buffer.from("Username:").toString("base64")}\r\n`);
				return;
			}
			done(tag, "NO Unsupported authentication");
			return;
		}
		if (!account) {
			done(tag, "NO Authenticate first");
			return;
		}
		if (verb === "LIST" || verb === "LSUB") {
			const boxes = await backend.list(account);
			const wanted = rest.split(/\s+/).at(-1)?.replace(/^"|"$/g, "") ?? "*";
			for (const box of boxes) {
				if (!nameMatches(wanted, box.name)) continue;
				send(`* ${verb === "LSUB" ? "LSUB" : "LIST"} (${box.attributes.join(" ")}) "/" ${imapQuote(box.name)}\r\n`);
			}
			done(tag, `OK ${verb} completed`);
			return;
		}
		if (verb === "NAMESPACE") {
			send('* NAMESPACE (("" "/")) NIL NIL\r\n');
			done(tag, "OK NAMESPACE completed");
			return;
		}
		if (verb === "STATUS") {
			const name = readMailbox(rest);
			const opened = name ? await backend.open(account, name) : null;
			if (!opened) {
				done(tag, "NO No such mailbox");
				return;
			}
			const unseen = opened.messages.filter((message) => !message.flags.includes("\\Seen")).length;
			send(`* STATUS ${imapQuote(name)} (MESSAGES ${opened.messages.length} UNSEEN ${unseen} UIDNEXT ${opened.uidNext} UIDVALIDITY ${opened.uidValidity})\r\n`);
			done(tag, "OK STATUS completed");
			return;
		}
		if (verb === "SELECT" || verb === "EXAMINE") {
			const name = readMailbox(rest);
			const opened = name ? await backend.open(account, name) : null;
			if (!opened) {
				done(tag, "NO [TRYCREATE] No such mailbox");
				return;
			}
			selected = { name, readOnly: verb === "EXAMINE" || !opened.writable, ...opened };
			send(`* ${opened.messages.length} EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n* OK [PERMANENTFLAGS (\\Seen \\Flagged)] Flags\r\n* OK [UIDVALIDITY ${opened.uidValidity}] UIDs\r\n* OK [UIDNEXT ${opened.uidNext}] Next\r\n`);
			done(tag, `OK [${selected.readOnly ? "READ-ONLY" : "READ-WRITE"}] ${verb} completed`);
			return;
		}
		if (verb === "CLOSE") {
			if (selected && !selected.readOnly) await expungeDeleted(selected);
			selected = null;
			done(tag, "OK CLOSE completed");
			return;
		}
		if (verb === "EXPUNGE") {
			if (!selected) {
				done(tag, "NO Select a mailbox first");
				return;
			}
			if (selected.readOnly) {
				done(tag, "NO Mailbox is read-only");
				return;
			}
			await expungeDeleted(selected);
			done(tag, "OK EXPUNGE completed");
			return;
		}
		if (verb === "IDLE") {
			pending = { kind: "idle", tag };
			send("+ idling\r\n");
			return;
		}
		if (verb === "APPEND") {
			const name = readMailbox(rest);
			if (!literalBytes || !name) {
				done(tag, "NO APPEND needs a mailbox and a message");
				return;
			}
			const flags = readFlags(rest);
			const uid = await backend.append(account, name, literalBytes, flags);
			if (uid === null) {
				done(tag, "NO [TRYCREATE] Append failed");
				return;
			}
			done(tag, `OK [APPENDUID 1 ${uid}] APPEND completed`);
			return;
		}
		let uidMode = false;
		let innerVerb = verb;
		let innerRest = rest;
		if (verb === "UID") {
			uidMode = true;
			const split = innerRest.indexOf(" ");
			innerVerb = (split < 0 ? innerRest : innerRest.slice(0, split)).toUpperCase();
			innerRest = split < 0 ? "" : innerRest.slice(split + 1);
		}
		if (!selected && (innerVerb === "FETCH" || innerVerb === "STORE" || innerVerb === "SEARCH")) {
			done(tag, "NO Select a mailbox first");
			return;
		}
		if (innerVerb === "FETCH" && selected) {
			await fetchCommand(tag, selected, innerRest, uidMode);
			return;
		}
		if (innerVerb === "STORE" && selected) {
			await storeCommand(tag, selected, innerRest, uidMode);
			return;
		}
		if (innerVerb === "SEARCH" && selected) {
			searchCommand(tag, selected, innerRest, uidMode);
			return;
		}
		done(tag, "BAD Unsupported command");
	}

	async function expungeDeleted(box: Selected) {
		const doomed = box.messages.filter((message) => message.flags.includes("\\Deleted") && message.writable);
		if (!doomed.length || !account) return;
		const removed = new Set(await backend.expunge(account, box.name, doomed.map((message) => message.id)));
		for (let index = box.messages.length - 1; index >= 0; index -= 1) {
			if (!removed.has(box.messages[index].id)) continue;
			box.messages.splice(index, 1);
			send(`* ${index + 1} EXPUNGE\r\n`);
		}
	}

	async function fetchCommand(tag: string, box: Selected, rest: string, uidMode: boolean) {
		const spec = rest.match(/^(\S+)\s+/)?.[1] ?? "1:*";
		const items = rest.slice(spec.length).trim().replace(/^\(/, "").replace(/\)$/, "");
		const seqs = parseSequence(spec, box.messages, uidMode);
		for (const seq of seqs) {
			const message = box.messages[seq - 1];
			const raw = await message.raw();
			const parts: Array<string | Uint8Array> = [`* ${seq} FETCH (`];
			let first = true;
			let addedUid = false;
			const add = (token: string) => {
				parts.push(first ? token : ` ${token}`);
				first = false;
			};
			const ensureUid = () => {
				if (addedUid) return;
				add(`UID ${message.uid}`);
				addedUid = true;
			};
			const wanted = splitFetch(items);
			const names = wanted.length ? wanted : ["FLAGS"];
			if (uidMode) ensureUid();
			for (const item of names) {
				const upper = item.toUpperCase();
				if (upper === "UID") ensureUid();
				else if (upper === "FLAGS") add(`FLAGS (${message.flags.join(" ")})`);
				else if (upper === "RFC822.SIZE") add(`RFC822.SIZE ${raw.byteLength}`);
				else if (upper === "INTERNALDATE") add(`INTERNALDATE ${imapQuote(formatInternalDate(message.date))}`);
				else if (upper === "ENVELOPE") add(`ENVELOPE ${envelope(message)}`);
				else if (upper === "RFC822" || upper.startsWith("BODY")) {
					const section = upper === "RFC822" ? "" : item.slice(item.indexOf("[")).replace(/]$/, "").replace(/^\[/, "");
					const peek = upper.startsWith("BODY.PEEK") || upper === "RFC822.HEADER";
					const bytes = upper === "RFC822.HEADER" ? sectionBytes(raw, "HEADER") : sectionBytes(raw, section);
					const label = upper === "RFC822" ? "RFC822" : upper.startsWith("BODY.PEEK") ? `BODY[${section}]` : upper === "RFC822.HEADER" ? "RFC822.HEADER" : `BODY[${section}]`;
					add(`${label} {${bytes.byteLength}}`);
					parts.push(Buffer.from("\r\n"));
					parts.push(bytes);
					if (!peek && message.writable && !message.flags.includes("\\Seen")) {
						message.flags.push("\\Seen");
						if (account) await backend.storeFlags(account, message.id, flagRecord(message.flags));
					}
				}
			}
			parts.push(")\r\n");
			for (const part of parts) send(part);
		}
		done(tag, "OK FETCH completed");
	}

	async function storeCommand(tag: string, box: Selected, rest: string, uidMode: boolean) {
		if (box.readOnly) {
			done(tag, "NO Mailbox is read-only");
			return;
		}
		const match = rest.match(/^(\S+)\s+(\S+)\s+(\(.*\)|\S+)\s*$/);
		if (!match || !account) {
			done(tag, "BAD STORE syntax");
			return;
		}
		const silent = match[2].toUpperCase().endsWith(".SILENT");
		const mode = match[2].toUpperCase().replace(".SILENT", "");
		const flags = readFlags(match[3]);
		const seqs = parseSequence(match[1], box.messages, uidMode);
		for (const seq of seqs) {
			const message = box.messages[seq - 1];
			if (!message.writable) {
				if (!silent) send(`* ${seq} FETCH (FLAGS (${message.flags.join(" ")}) UID ${message.uid})\r\n`);
				continue;
			}
			const previous = message.flags;
			const next = new Set(mode === "FLAGS" ? [] : message.flags);
			if (mode === "FLAGS" || mode === "+FLAGS") for (const flag of flags) next.add(flag);
			if (mode === "-FLAGS") for (const flag of flags) next.delete(flag);
			message.flags = [...next];
			const stored = await backend.storeFlags(account, message.id, flagRecord(message.flags));
			if (!stored) message.flags = previous;
			if (!silent) send(`* ${seq} FETCH (FLAGS (${message.flags.join(" ")}) UID ${message.uid})\r\n`);
		}
		done(tag, "OK STORE completed");
	}

	function searchCommand(tag: string, box: Selected, rest: string, uidMode: boolean) {
		const tokens = searchTokens(rest);
		const hits: number[] = [];
		for (let seq = 1; seq <= box.messages.length; seq += 1) {
			const match = evaluateImapSearch(box.messages, box.messages[seq - 1], seq, tokens, uidMode);
			if (match === "bad") {
				done(tag, "BAD Unsupported search key");
				return;
			}
			if (match) hits.push(uidMode ? box.messages[seq - 1].uid : seq);
		}
		send(`* SEARCH${hits.map((hit) => ` ${hit}`).join("")}\r\n`);
		done(tag, "OK SEARCH completed");
	}

	function attach(target: Socket) {
		target.setTimeout(10 * 60 * 1000);
		target.on("timeout", () => target.destroy());
		target.on("data", onData);
		target.on("error", () => target.destroy());
	}

	attach(active);
	send(`* OK [CAPABILITY ${capability(secure)}] ${secure ? "Mailflare" : "Mailflare"} ready\r\n`);
}

function flagRecord(flags: string[]): { seen: boolean; flagged: boolean } {
	return { seen: flags.includes("\\Seen"), flagged: flags.includes("\\Flagged") };
}

function envelope(message: ImapMessage): string {
	const date = imapQuote(formatInternalDate(message.date));
	const subject = message.subject ? imapQuote(message.subject) : "NIL";
	const from = addressList(message.from);
	const messageId = message.messageId ? imapQuote(message.messageId) : "NIL";
	const inReplyTo = message.inReplyTo ? imapQuote(message.inReplyTo) : "NIL";
	return `(${date} ${subject} ${from} ${from} ${from} ${addressList(message.to)} ${addressList(message.cc)} NIL ${inReplyTo} ${messageId})`;
}

function parseLogin(rest: string): { username: string; password: string } | null {
	const tokens = tokenize(rest);
	if (tokens.length < 2) return null;
	return { username: tokens[0], password: tokens[1] };
}

function tokenize(value: string): string[] {
	const tokens: string[] = [];
	let index = 0;
	while (index < value.length) {
		while (value[index] === " ") index += 1;
		if (index >= value.length) break;
		if (value[index] === '"') {
			let token = "";
			index += 1;
			while (index < value.length && value[index] !== '"') {
				if (value[index] === "\\" && index + 1 < value.length) {
					token += value[index + 1];
					index += 2;
					continue;
				}
				token += value[index];
				index += 1;
			}
			index += 1;
			tokens.push(token);
			continue;
		}
		const start = index;
		while (index < value.length && value[index] !== " ") index += 1;
		tokens.push(value.slice(start, index));
	}
	return tokens;
}

function readMailbox(rest: string): string {
	return tokenize(rest)[0] ?? "";
}

function readFlags(rest: string): string[] {
	const match = rest.match(/\(([^)]*)\)/);
	if (!match) return [];
	return match[1].split(/\s+/).filter((flag) => flag.startsWith("\\"));
}

function splitFetch(items: string): string[] {
	const found: string[] = [];
	let index = 0;
	while (index < items.length) {
		while (items[index] === " ") index += 1;
		if (index >= items.length) break;
		const start = index;
		if (items[index] === "(") {
			let depth = 0;
			while (index < items.length) {
				if (items[index] === "(") depth += 1;
				if (items[index] === ")") depth -= 1;
				index += 1;
				if (depth === 0) break;
			}
			continue;
		}
		while (index < items.length && items[index] !== " " && items[index] !== "[") index += 1;
		if (items[index] === "[") {
			while (index < items.length && items[index] !== "]") index += 1;
			if (items[index] === "]") index += 1;
			if (items.slice(index).trimStart().startsWith("<")) {
				while (index < items.length && items[index] !== ">") index += 1;
				if (items[index] === ">") index += 1;
			}
		}
		found.push(items.slice(start, index));
	}
	return found;
}

function nameMatches(pattern: string, name: string): boolean {
	if (pattern === "*" || pattern === "%" || pattern === '""') return true;
	const source = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*").replace(/%/g, "[^/]*");
	return new RegExp(`^${source}$`, "i").test(name);
}

function decode64(value: string): string {
	try {
		return Buffer.from(value.trim(), "base64").toString("utf8");
	} catch {
		return "";
	}
}

function searchTokens(rest: string): string[] {
	const tokens = tokenize(rest).flatMap((token) => token.split(/(?=[()])|(?<=[()])/)).map((token) => token.trim()).filter((token) => token && token !== "(" && token !== ")");
	if (tokens[0]?.toUpperCase() === "CHARSET") return tokens.slice(2);
	return tokens.length ? tokens : ["ALL"];
}

const SEARCH_TEXT = new Set(["FROM", "TO", "CC", "BCC", "SUBJECT", "BODY", "TEXT"]);

function searchText(message: ImapMessage, key: string): string {
	if (key === "FROM") return message.from ?? "";
	if (key === "TO") return message.to ?? "";
	if (key === "CC" || key === "BCC") return message.cc ?? "";
	if (key === "SUBJECT") return message.subject ?? "";
	if (key === "BODY") return message.text ?? "";
	return [message.from, message.to, message.cc, message.subject, message.text, message.messageId].filter(Boolean).join("\n");
}

/**
 * One message against an IMAP search. An unsupported key is `"bad"` so the
 * command fails instead of matching every message.
 */
export function evaluateImapSearch(messages: ImapMessage[], message: ImapMessage, seq: number, tokens: string[], uidMode: boolean): boolean | "bad" {
	const flags = new Set(message.flags.map((flag) => flag.toUpperCase()));
	const contains = (key: string, value: string) => searchText(message, key).toLowerCase().includes(value.toLowerCase());
	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index].toUpperCase();
		if (token === "ALL" || token === "OLD") continue;
		if (token === "OR" || token === "NOT" || token === "HEADER" || token === "LARGER" || token === "SMALLER") return "bad";
		if (token === "SEEN" && !flags.has("\\SEEN")) return false;
		else if (token === "UNSEEN" && flags.has("\\SEEN")) return false;
		else if (token === "FLAGGED" && !flags.has("\\FLAGGED")) return false;
		else if (token === "UNFLAGGED" && flags.has("\\FLAGGED")) return false;
		else if (token === "DELETED" && !flags.has("\\DELETED")) return false;
		else if (token === "UNDELETED" && flags.has("\\DELETED")) return false;
		else if (token === "NEW" || token === "RECENT") return false;
		else if (SEARCH_TEXT.has(token)) {
			const value = tokens[index + 1];
			if (value === undefined) return "bad";
			index += 1;
			if (!contains(token, value)) return false;
		} else if (token === "SINCE" || token === "BEFORE" || token === "ON") {
			const parsed = Date.parse(tokens[index + 1] ?? "");
			index += 1;
			if (Number.isNaN(parsed)) return false;
			const day = message.date.getTime();
			if (token === "SINCE" && day < parsed) return false;
			if (token === "BEFORE" && day >= parsed) return false;
			if (token === "ON" && new Date(day).toDateString() !== new Date(parsed).toDateString()) return false;
		} else if (/^[0-9:*]+$/.test(token)) {
			const seqs = parseSequence(token, messages, uidMode);
			if (!seqs.includes(seq)) return false;
		} else return "bad";
	}
	return true;
}

/** Implicit TLS on `port`, or cleartext plus STARTTLS when `implicit` is false. `0` does not listen. */
export function listenImap(
	backend: ImapBackend,
	options: { port: number; host?: string; implicit: boolean; tls: ImapTlsMaterial | null; onBound?: () => void },
): { close: () => void } | null {
	if (options.port <= 0 || !options.tls) return null;
	let open = 0;
	const onSocket = (socket: Socket, secure: boolean) => {
		open += 1;
		if (open > MAX_CONNECTIONS) {
			socket.end("* BYE Too many connections\r\n");
			return;
		}
		socket.on("close", () => {
			open -= 1;
		});
		serveImapConnection(socket, backend, { secure, tls: options.tls });
	};
	const server = options.implicit
		? createTlsServer({ key: options.tls.key, cert: options.tls.cert }, (socket) => onSocket(socket, true))
		: createNetServer((socket) => onSocket(socket, false));
	server.on("error", (error) => console.error(`IMAP listener on ${options.port} failed`, error));
	server.listen(options.port, options.host ?? "0.0.0.0", () => {
		console.log(`IMAP ${options.implicit ? "implicit TLS" : "STARTTLS"} listening on ${options.host ?? "0.0.0.0"}:${options.port}`);
		options.onBound?.();
	});
	return server;
}
