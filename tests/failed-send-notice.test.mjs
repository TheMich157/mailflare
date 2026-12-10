import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-failed-send-notice-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://mail.example/" });
after(() => dom.window.close());
for (const key of ["window", "document", "HTMLElement", "Element", "Node", "Event"]) {
	globalThis[key] = key === "window" ? dom.window : dom.window[key];
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mocks = new Map([
	["next/navigation", `export function useRouter() { return { refresh() { globalThis.__refreshed = true; }, push() {} }; }`],
	["@/components/language-provider", `export function useLanguage() { return { t: (key) => key }; }`],
	["@/lib/auth/client", `export function authFetch(url, init) { return globalThis.__failedFetch(url, init); }`],
	["@/lib/messages/detail-cache", `export function clearMessageDetailCache() { globalThis.__cleared = true; }`],
]);

await build({
	stdin: {
		contents: `
			import { createElement } from "react";
			import { createRoot } from "react-dom/client";
			import { act } from "react";
			import { FailedSendNotice } from "@/components/messages/failed-send-notice";

			async function settle() {
				await act(async () => {
					for (let turn = 0; turn < 4; turn++) await new Promise((resolve) => setImmediate(resolve));
				});
			}

			export async function mount(messageId) {
				document.body.replaceChildren();
				const container = document.createElement("div");
				document.body.appendChild(container);
				const root = createRoot(container);
				await act(async () => { root.render(createElement(FailedSendNotice, { messageId })); });
				await settle();
				return {
					text: () => document.body.textContent,
					async retry() {
						await act(async () => { document.querySelector("button").click(); });
						await settle();
					},
					async unmount() { await act(async () => { root.unmount(); }); },
				};
			}
		`,
		resolveDir: root,
		loader: "tsx",
	},
	outfile: join(outDir, "notice.mjs"),
	bundle: true,
	platform: "browser",
	format: "esm",
	target: "es2022",
	tsconfig: join(root, "tsconfig.json"),
	external: ["react", "react-dom", "react-dom/client", "jsdom"],
	alias: { "@": join(root, "src") },
	banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
	plugins: [{
		name: "failed-send-notice-mocks",
		setup(builder) {
			builder.onResolve({ filter: /.*/ }, (args) => {
				if (mocks.has(args.path)) return { path: args.path, namespace: "failed-send-notice-mock" };
				return undefined;
			});
			builder.onLoad({ filter: /.*/, namespace: "failed-send-notice-mock" }, (args) => ({ contents: mocks.get(args.path), loader: "js" }));
		},
	}],
	logLevel: "silent",
});

const { mount } = await import(pathToFileURL(join(outDir, "notice.mjs")).href);

test("the Sent banner shows the provider error and posts a retry", async () => {
	const calls = [];
	globalThis.__refreshed = false;
	globalThis.__cleared = false;
	globalThis.__failedFetch = async (url, init) => {
		calls.push({ url, method: init?.method ?? "GET" });
		if (String(url).endsWith("/send-status")) {
			return new Response(JSON.stringify({ status: "failed", error: "Resend: The dev.clipsyncloud.com domain is not verified" }), { status: 200 });
		}
		return new Response(JSON.stringify({ ok: true }), { status: 200 });
	};
	const view = await mount("msg_1");
	assert.match(view.text(), /compose\.error\.sendFailed/);
	assert.match(view.text(), /dev\.clipsyncloud\.com domain is not verified/);
	await view.retry();
	assert.deepEqual(calls.map((call) => call.method + " " + call.url), [
		"GET /api/messages/msg_1/send-status",
		"POST /api/messages/msg_1/retry-send",
	]);
	assert.equal(globalThis.__refreshed, true);
	assert.equal(globalThis.__cleared, true);
	await view.unmount();
});
