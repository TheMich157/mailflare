import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { parse } from "node:url";
import next from "next";
import { WebSocketServer } from "ws";
import { getUserFromSession } from "@/lib/auth/session";
import { getSessionTokenFromRequest } from "@/lib/realtime/utils";
import { processInboundMessage } from "@/lib/email/inbound";
import { processAgentDraftJob } from "@/lib/agent/jobs/utils";
import { processOutboundQueue, type OutboundQueueMessage } from "@/lib/email/send";
import { processWebhookRetry, type WebhookRetryMessage } from "@/lib/email/webhooks";
import { processImportJob } from "@/lib/import/jobs";
import { handleDavRequest, isDavPath } from "@/lib/dav/handler";
import { guardMtaStsHost, hostnameOf, isMtaStsHost } from "@/lib/deliverability/mta-sts";
import { applyPendingMigrations } from "@/lib/migrations/service";
import { isImportJobMessage, isInboundQueueMessage, isWebhookRetryMessage } from "../worker-utils";
import { createNodeRuntime } from "./runtime/env";
import { isRealtimeOriginAllowed } from "./runtime/realtime-origin";
import { serveFetch } from "./runtime/fetch-adapter";
import { applyMigrations } from "./runtime/migrate";
import { startScheduler } from "./runtime/scheduler";
import { startSmtpListener } from "./runtime/smtp";
import { startClientMailListeners } from "./runtime/client-mail";
import { clientMailBindPlan } from "@/lib/mail/client-config";
import { canonicalDiscoveryPath } from "@/lib/mail/autodiscover";
import { warnTurnstileConfiguration } from "@/lib/auth/turnstile";
import { clientIpFromForwarded, forwardedHop, trustedProxyHops, trustReverseProxy } from "@/lib/http/forwarded";

/**
 * Port 25 is why a host such as Railway starts the container as root. The
 * image user is `node`; root is only required for a privileged SMTP port, and
 * Railway cannot add CAP_NET_BIND_SERVICE. Say so in the log. An unprivileged
 * SMTP port is handed to `node` by docker/entrypoint.sh before this runs.
 */
function warnIfStillRoot(ports: number[]) {
	if (process.platform === "win32" || typeof process.getuid !== "function" || process.getuid() !== 0) return;
	const privileged = ports.filter((port) => port > 0 && port < 1024);
	if (!privileged.length) return;
	console.warn(
		`Mailflare is running as root so it can bind port ${privileged.join(", ")}. IMAP, SMTP submission and inbound SMTP all count: set IMAP_PORT, IMAP_PORT_STARTTLS, SMTPS_PORT, SUBMISSION_PORT and SMTP_INBOUND_PORT to 0 or 1024 or higher before the image drops to the node user. Railway has no capability setting, so remove RAILWAY_RUN_UID=0 only after every one of those ports has moved.`,
	);
}

function firstHeader(value: string | string[] | undefined): string | undefined {
	const raw = Array.isArray(value) ? value[0] : value;
	return raw?.split(",")[0]?.trim() || undefined;
}

/**
 * The self-hosted entrypoint: one Node process serving the Next app, the
 * realtime WebSocket, the SMTP listener, the job queues and the backup
 * schedule, the same jobs worker.ts spreads across Cloudflare products.
 */
async function main() {
	warnTurnstileConfiguration();
	const port = Number(process.env.PORT ?? 3000);
	const host = process.env.HOST ?? "0.0.0.0";
	const dev = process.env.NODE_ENV !== "production";
	const runtime = createNodeRuntime();
	const { env } = runtime;
	globalThis.__mailflareNodeEnv = env;

	const migrated = runtime.database
		? await applyMigrations(runtime.database, resolve(process.env.MIGRATIONS_DIR ?? join(process.cwd(), "drizzle", "migrations")))
		: (await applyPendingMigrations(env.DB)).applied;
	if (migrated.length) console.log(`Applied ${migrated.length} migration(s): ${migrated.join(", ")}`);

	runtime.inboundQueue.setConsumer(async (body) => {
		if (isInboundQueueMessage(body)) await processInboundMessage(env, body);
	});
	runtime.outboundQueue.setConsumer(async (body) => {
		if (isWebhookRetryMessage(body)) await processWebhookRetry(env, body as WebhookRetryMessage);
		else if (isImportJobMessage(body)) await processImportJob(env, body);
		else await processOutboundQueue(env, body as OutboundQueueMessage);
	});
	runtime.agentQueue.setConsumer(async (body) => {
		if (typeof body === "object" && body !== null && (body as { kind?: unknown }).kind === "agent.draft" && typeof (body as { jobId?: unknown }).jobId === "string") await processAgentDraftJob(env, (body as { jobId: string }).jobId);
	});

	const app = next({ dev, dir: process.cwd(), hostname: host, port });
	const handle = app.getRequestHandler();
	await app.prepare();

	// TRUST_PROXY is the number of trusted hops (see trustedProxyHops).
	// A single reverse proxy uses 1. On Railway set TRUST_PROXY=2: the
	// header is "client, edge" and the socket is a third address, so hop 1
	// is the edge and every login would share one rate-limit bucket.
	const trustedHops = trustedProxyHops();
	const trustProxy = trustReverseProxy();

	const server = createServer((request, response) => {
		// An mta-sts.<domain> host serves the policy file and nothing else of the app.
		const blocked = guardMtaStsHost({ hostname: hostnameOf(request.headers.host ?? ""), pathname: parse(request.url ?? "/").pathname ?? "/", method: request.method ?? "GET" });
		if (blocked) {
			void blocked.text().then((body) => {
				response.writeHead(blocked.status, Object.fromEntries(blocked.headers));
				response.end(request.method === "HEAD" ? undefined : body);
			});
			return;
		}
		// The only client IP that cannot be forged is the socket's. Next sees
		// re-serialized headers, so stamp the resolved IP into a private header
		// after removing every client-supplied forwarding header — otherwise a
		// direct attacker could rotate them to dodge the login rate limiter.
		const forwardedFor = request.headers["x-forwarded-for"];
		let clientIp = clientIpFromForwarded({
			forwardedFor,
			socketAddress: request.socket.remoteAddress,
			trustedHops,
		});
		// X-Real-IP is only a fallback when the proxy did not append X-Forwarded-For.
		if (trustedHops > 0 && !firstHeader(forwardedFor)) {
			clientIp = firstHeader(request.headers["x-real-ip"]) ?? clientIp;
		}
		delete request.headers["cf-connecting-ip"];
		delete request.headers["x-forwarded-for"];
		delete request.headers["x-real-ip"];
		delete request.headers["x-mailflare-client-ip"];
		if (clientIp) request.headers["x-mailflare-client-ip"] = clientIp;
		// Keep only the hop this proxy appended. A client can prepend its own
		// scheme or host, and several checks used to read that first entry.
		const proto = trustProxy ? forwardedHop(request.headers["x-forwarded-proto"])?.toLowerCase() : undefined;
		const forwardedHost = trustProxy ? forwardedHop(request.headers["x-forwarded-host"]) : undefined;
		if (proto === "https" || proto === "http") request.headers["x-forwarded-proto"] = proto;
		else delete request.headers["x-forwarded-proto"];
		if (forwardedHost) request.headers["x-forwarded-host"] = forwardedHost;
		else delete request.headers["x-forwarded-host"];
		const parsedUrl = parse(request.url ?? "/", true);
		const discovery = canonicalDiscoveryPath(parsedUrl.pathname ?? "");
		if (discovery && (parsedUrl.pathname ?? "") !== discovery) {
			const search = parsedUrl.search ?? "";
			request.url = `${discovery}${search}`;
			parsedUrl.pathname = discovery;
		}
		// CalDAV/CardDAV: PROPFIND and REPORT cannot be Next route handlers, so they are served before Next.
		if (isDavPath(parsedUrl.pathname ?? "")) return void serveFetch(handleDavRequest, request, response, env);
		void handle(request, response, parsedUrl);
	});

	const wss = new WebSocketServer({ noServer: true });
	server.on("upgrade", (request, socket, head) => {
		if (isMtaStsHost(hostnameOf(request.headers.host ?? ""))) {
			socket.destroy();
			return;
		}
		const { pathname } = parse(request.url ?? "/");
		if (pathname !== "/api/realtime") {
			// Next's own dev-mode HMR socket, or anything else, is not ours.
			if (dev) app.getUpgradeHandler()(request, socket, head);
			else socket.destroy();
			return;
		}
		if (!isRealtimeOriginAllowed(request.headers, { appUrl: env.APP_URL, trustProxy })) {
			socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
			socket.destroy();
			return;
		}
		const cookie = request.headers.cookie ?? "";
		const token = getSessionTokenFromRequest(new Request("http://localhost/", { headers: { cookie } }));
		void getUserFromSession(env, token).then((user) => {
			if (!user || user.disabled) {
				socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
				socket.destroy();
				return;
			}
			wss.handleUpgrade(request, socket, head, (ws) => runtime.realtime.attach(user.id, ws));
		}).catch((error) => {
			// A failed session lookup must not leave the socket hanging.
			console.error("Realtime session lookup failed", error);
			socket.write("HTTP/1.1 500 Internal Server Error\r\n\r\n");
			socket.destroy();
		});
	});

	const smtpPort = Number(process.env.SMTP_INBOUND_PORT ?? 25);
	const smtpEnabled = smtpPort > 0;
	const clientMail = clientMailBindPlan();
	let listenersLeft = 1 + (smtpEnabled ? 1 : 0) + clientMail.length;
	const listenerBound = () => {
		listenersLeft -= 1;
		if (listenersLeft === 0) warnIfStillRoot([smtpEnabled ? smtpPort : 0, ...clientMail.map((listener) => listener.port)]);
	};

	server.listen(port, host, () => {
		console.log(`Mailflare listening on http://${host}:${port} (data in ${runtime.dataDir})`);
		listenerBound();
	});

	const clientMailServers = startClientMailListeners(env, { hostname: process.env.MAIL_HOSTNAME, onBound: listenerBound });

	if (smtpEnabled) {
		startSmtpListener(env, runtime.mailer, {
			port: smtpPort,
			host: process.env.SMTP_INBOUND_HOST,
			maxSize: Number(process.env.SMTP_MAX_SIZE ?? 36 * 1024 * 1024),
			hostname: process.env.MAIL_HOSTNAME,
			tls: process.env.SMTP_TLS_KEY && process.env.SMTP_TLS_CERT ? { keyPath: process.env.SMTP_TLS_KEY, certPath: process.env.SMTP_TLS_CERT } : null,
			onBound: listenerBound,
		});
	}
	const stopScheduler = startScheduler(env);

	const shutdown = () => {
		stopScheduler();
		runtime.inboundQueue.stop();
		runtime.outboundQueue.stop();
		runtime.agentQueue.stop();
		for (const mailServer of clientMailServers) mailServer.close();
		server.close(() => process.exit(0));
		setTimeout(() => process.exit(0), 5000).unref();
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);
}

main().catch((error) => {
	console.error("Mailflare failed to start", error);
	process.exit(1);
});
