"use client";

import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Download } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface BeforeInstallPromptEvent extends Event {
	readonly platforms: string[];
	readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
	prompt(): Promise<void>;
}

type PwaInstallContextValue = {
	canPrompt: boolean;
	isInstalled: boolean;
	installing: boolean;
	promptInstall: () => Promise<"accepted" | "dismissed" | "manual">;
};

const PwaInstallContext = createContext<PwaInstallContextValue>({
	canPrompt: false,
	isInstalled: false,
	installing: false,
	promptInstall: async () => "manual",
});

function readInstalledDisplayMode(): boolean {
	return window.matchMedia("(display-mode: standalone)").matches
		|| window.matchMedia("(display-mode: window-controls-overlay)").matches
		|| (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function subscribeInstalledDisplayMode(onChange: () => void): () => void {
	const queries = [
		window.matchMedia("(display-mode: standalone)"),
		window.matchMedia("(display-mode: window-controls-overlay)"),
	];
	for (const query of queries) query.addEventListener("change", onChange);
	return () => {
		for (const query of queries) query.removeEventListener("change", onChange);
	};
}

export function PwaInstallProvider({ children }: { children: React.ReactNode }) {
	const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
	const [installedEvent, setInstalledEvent] = useState(false);
	const [installing, setInstalling] = useState(false);
	const displayInstalled = useSyncExternalStore(subscribeInstalledDisplayMode, readInstalledDisplayMode, () => false);
	const isInstalled = displayInstalled || installedEvent;

	useEffect(() => {
		function onBeforeInstallPrompt(event: Event) {
			event.preventDefault();
			setDeferredPrompt(event as BeforeInstallPromptEvent);
		}
		function onAppInstalled() {
			setDeferredPrompt(null);
			setInstalledEvent(true);
		}

		window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
		window.addEventListener("appinstalled", onAppInstalled);
		return () => {
			window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
			window.removeEventListener("appinstalled", onAppInstalled);
		};
	}, []);

	const promptInstall = useCallback(async (): Promise<"accepted" | "dismissed" | "manual"> => {
		if (!deferredPrompt) return "manual";
		setInstalling(true);
		try {
			await deferredPrompt.prompt();
			const choice = await deferredPrompt.userChoice;
			if (choice.outcome === "accepted") {
				setDeferredPrompt(null);
				setInstalledEvent(true);
			}
			return choice.outcome;
		} finally {
			setInstalling(false);
		}
	}, [deferredPrompt]);

	return (
		<PwaInstallContext.Provider value={{ canPrompt: !!deferredPrompt, isInstalled, installing, promptInstall }}>
			{children}
		</PwaInstallContext.Provider>
	);
}

export function usePwaInstall() {
	return useContext(PwaInstallContext);
}

export function InstallDesktopAppButton({
	variant = "sidebar",
	className = "",
}: {
	variant?: "sidebar" | "primary";
	className?: string;
}) {
	const { canPrompt, isInstalled, installing, promptInstall } = usePwaInstall();
	const [helpOpen, setHelpOpen] = useState(false);

	if (isInstalled) return null;

	async function handleClick() {
		const outcome = await promptInstall();
		if (outcome === "manual") setHelpOpen(true);
	}

	return (
		<>
			{variant === "primary" ? (
				<Button type="button" onClick={handleClick} disabled={installing} className={`w-full rounded-full ${className}`}>
					<Download className="mr-2 h-4 w-4" />
					{installing ? "Installing…" : canPrompt ? "Install Desktop App" : "Add to Desktop as App"}
				</Button>
			) : (
				<button
					type="button"
					onClick={handleClick}
					disabled={installing}
					className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50/80 dark:text-blue-400 dark:hover:bg-blue-950/40 transition-colors ${className}`}
				>
					<span className="flex items-center gap-1.5">
						<Download className="h-3.5 w-3.5" />
						{installing ? "Installing…" : "Install Desktop App"}
					</span>
				</button>
			)}

			<Dialog open={helpOpen} onOpenChange={setHelpOpen}>
				<DialogContent className="w-[min(460px,calc(100vw-32px))]">
					<DialogHeader>
						<DialogTitle>Add Mail to your Desktop</DialogTitle>
						<DialogDescription>
							Install this mail app to your desktop for its own window, taskbar icon, and instant passkey sign-in.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-3 text-xs text-neutral-600">
						<div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 space-y-1">
							<p className="font-semibold text-neutral-900">Chrome / Edge / Brave</p>
							<p>Click the <strong>Install app</strong> icon in the right side of the address bar (or open Menu → <strong>Save and share → Install page as app</strong>).</p>
						</div>
						<div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 space-y-1">
							<p className="font-semibold text-neutral-900">Safari (macOS / iOS)</p>
							<p>Click <strong>File → Add to Dock</strong> on Mac, or tap <strong>Share → Add to Home Screen</strong> on iPhone/iPad.</p>
						</div>
						<div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 flex items-center justify-between gap-2">
							<div>
								<p className="font-semibold text-neutral-900">Flectar Mail Native Client (~20 MB RAM)</p>
								<p className="text-[11px] text-neutral-600">Prefer a native Rust Windows `.exe`? Download it from GitHub Actions.</p>
							</div>
							<a
								href="https://github.com/TheMich157/mailflare/actions/workflows/build-desktop.yml"
								target="_blank"
								rel="noreferrer"
								className="inline-flex h-7 shrink-0 items-center rounded-lg bg-blue-600 px-2.5 text-[11px] font-semibold text-white hover:bg-blue-700"
							>
								Download
							</a>
						</div>
						<div className="flex justify-end">
							<Button type="button" size="sm" onClick={() => setHelpOpen(false)}>Got it</Button>
						</div>
					</div>
				</DialogContent>
			</Dialog>
		</>
	);
}
