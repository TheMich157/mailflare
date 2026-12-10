import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const statePath = process.env.MAILFLARE_TEST_STATE_PATH ?? join(tmpdir(), "mailflare-playwright-state");
process.env.MAILFLARE_TEST_STATE_PATH = statePath;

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
					MAILFLARE_TEST_STATE_PATH: statePath,
					APP_URL: "http://localhost:3000",
					NODE_ENV: "development",
				},
				// Use PLAYWRIGHT_BASE_URL explicitly when targeting an existing dev server.
				reuseExistingServer: false,
				timeout: 180_000,
			},
});
