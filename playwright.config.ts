import { defineConfig, devices } from "@playwright/test";

function seedAppUrl(value: string | undefined): string {
	try {
		const url = new URL(value ?? "");
		const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
		if ((url.protocol === "http:" || url.protocol === "https:") && (host === "localhost" || host === "127.0.0.1" || host === "::1")) return value!;
	} catch {
		// A public APP_URL must not be forwarded into the local seed server.
	}
	return "http://localhost:3000";
}

export default defineConfig({
	testDir: "./tests/e2e",
	fullyParallel: false,
	workers: 1,
	retries: 0,
	reporter: [["list"]],
	use: {
		baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000",
		trace: "retain-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	webServer: process.env.PLAYWRIGHT_BASE_URL
		? undefined
		: {
				command: "npm run dev -- --strictPort",
				url: "http://localhost:3000/login",
				env: {
					...process.env,
					MAILFLARE_ALLOW_SEED: "1",
					APP_URL: "http://localhost:3000",
					NODE_ENV: "development",
				},
				// Use PLAYWRIGHT_BASE_URL explicitly when targeting an existing dev server.
				reuseExistingServer: false,
				timeout: 180_000,
				env: {
					...process.env,
					MAILFLARE_ALLOW_SEED: "1",
					APP_URL: seedAppUrl(process.env.APP_URL),
				},
			},
});
