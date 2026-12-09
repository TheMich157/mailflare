"use client";

import { useLanguage } from "@/components/language-provider";
import { useEffect, useRef, useState } from "react";
import { prepareReaderEmailHtml } from "@/lib/remote-images/reader";
import { collapseQuotedEmailHtml } from "@/app/(dashboard)/inbox/[messageId]/quote-collapse-utils";

const BASE_STYLE = `
:host { display:block; min-width:0; isolation:isolate; contain:paint; }
:host(.mf-dark:not(.mf-authored-dark)) { filter:invert(1) hue-rotate(180deg); }
:host(.mf-dark:not(.mf-authored-dark)) img, :host(.mf-dark:not(.mf-authored-dark)) video, :host(.mf-dark:not(.mf-authored-dark)) picture { filter:invert(1) hue-rotate(180deg); }
img:not([src]) { display:none !important; }
td:has(> img:not([src])):not(:has(*:not(img))) { display:none !important; }
table.mf-bg { max-width:680px !important; margin:4px 0 !important; border-radius:18px !important; overflow:hidden !important; border:1px solid rgba(15,23,42,0.12) !important; box-shadow:0 10px 30px -14px rgba(15,23,42,0.28) !important; }
table.mf-card { border:1px solid rgba(255,255,255,0.08) !important; }
.mf-text p { margin:0 0 12px; }
.mf-text p:last-child { margin-bottom:0; }
.mf-muted a { text-decoration:none !important; }
.mf-muted a:hover { text-decoration:underline !important; }
.mf-muted a[href*="github.com/TheMich157/mailflare"] { display:none !important; }
.mf-muted br:has(+ a[href*="github.com/TheMich157/mailflare"]) { display:none !important; }
.email-quote-toggle { margin-top:1.4em; }
.email-quote-toggle > summary { cursor:pointer; list-style:none; width:26px; border-radius:20px; background:#ececec; text-align:center; }
.email-quote-toggle > summary::-webkit-details-marker { display:none; }
.email-quote-toggle > summary::before { content:'•••'; }
.email-quote-content { display:flow-root; }
:host(.mf-dense) p { margin-top:0; }
`;

export function EmailHtmlRenderer({ html, className, dense = false, preserveLeadingQuote = false, autoAllowRemote = false, onAllowRemote }: {
	html: string; className?: string;
	/** Tighter block spacing for short internal text such as notes. */
	dense?: boolean;
	preserveLeadingQuote?: boolean;
	/** Load remote content without a click; the reader can still block it. */
	autoAllowRemote?: boolean;
	/** Called when the reader chooses to load remote content. */
	onAllowRemote?: () => void;
}) {
	const { t } = useLanguage();
	const quoteToggleLabel = t("message.quote.toggle");
	const host = useRef<HTMLDivElement>(null);
	const [choice, setChoice] = useState<{ source: string; allow: boolean } | null>(null);
	const [hasRemote, setHasRemote] = useState(false);
	const allowRemote = choice?.source === html ? choice.allow : autoAllowRemote;
	// Mail is authored for white paper. Under the dark theme it is inverted
	// (images inverted back) instead of glaring as a white slab.
	useEffect(() => {
		const root = document.documentElement;
		const sync = () => host.current?.classList.toggle("mf-dark", root.classList.contains("dark"));
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["class"] });
		return () => observer.disconnect();
	}, []);
	useEffect(() => {
		if (!host.current) return;
		host.current.dir = document.documentElement.dir || "ltr";
		const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: "open" });
		const prepared = prepareReaderEmailHtml(html, {
			reader: true,
			allowRemote,
			proxyRemote: document.documentElement.dataset.remoteImageProxy !== "disabled",
		});
		const isBrandedEmail = /class="[^"]*\bmf-bg\b/i.test(prepared.html);
		host.current.classList.toggle("mf-authored-dark", isBrandedEmail);
		setHasRemote(prepared.hasRemote);
		const base = document.createElement("style");
		base.textContent = `${BASE_STYLE}\n${prepared.rootTag} { display:block; font:14px/1.5 Arial,sans-serif; color:#202124; background:${isBrandedEmail ? "transparent" : "#fff"}; color-scheme:light; }\n${prepared.bodyTag} { display:block; ${isBrandedEmail ? "background:transparent !important;" : ""} }\n:host(.mf-dark) ${prepared.rootTag} { background:transparent; }\n:host(.mf-dense) ${prepared.rootTag} { background:transparent; }`;
		const content = document.createElement("template");
		content.innerHTML = collapseQuotedEmailHtml(prepared.html, preserveLeadingQuote, quoteToggleLabel) ?? "";
		root.replaceChildren(base, content.content);
		const mailBody = root.querySelector(prepared.bodyTag);
		// An LTR scroller cannot reach left-side overflow from an RTL email.
		if (mailBody) host.current.dir = window.getComputedStyle(mailBody).direction;
		// Document fragment navigation does not automatically find IDs inside a shadow tree.
		const navigate = (event: Event) => {
			const target = event.target as Element | null;
			const anchor = target?.closest("a[href]");
			const href = anchor?.getAttribute("href");
			if (!href?.startsWith("#")) return;
			event.preventDefault();
			try {
				const id = decodeURIComponent(href.slice(1));
				const destination = root.getElementById(id) ?? Array.from(root.querySelectorAll("a[name]")).find(node => node.getAttribute("name") === id);
				destination?.scrollIntoView({ block: "start" });
			} catch { /* Ignore malformed fragments. */ }
		};
		root.addEventListener("click", navigate);
		return () => root.removeEventListener("click", navigate);
	}, [html, allowRemote, preserveLeadingQuote, quoteToggleLabel]);
	return <div className={`min-w-0 max-w-full ${className ?? ""}`}>
		{hasRemote && !allowRemote && <div className="mb-3 flex max-w-[680px] flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200/80 bg-neutral-50/90 px-3.5 py-2 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900/70 dark:text-neutral-400">
			<span>External images are hidden for your privacy.</span>
			<button type="button" aria-pressed={allowRemote} className="rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-blue-600 shadow-xs ring-1 ring-neutral-200 transition-colors hover:bg-blue-50 hover:text-blue-700 dark:bg-neutral-800 dark:text-blue-400 dark:ring-neutral-700 dark:hover:bg-neutral-700"
				onClick={() => {
					if (!allowRemote) onAllowRemote?.();
					setChoice({ source: html, allow: !allowRemote });
				}}>
				{t("message.allowRemote")}
			</button>
		</div>}
		<div className={`max-w-full overflow-x-auto${dense ? " mf-dense" : ""}`} ref={host} />
	</div>;
}
