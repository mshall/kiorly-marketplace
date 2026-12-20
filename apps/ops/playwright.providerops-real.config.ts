import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

/**
 * OB-15 Provider Operations Center and OB-21 provisioning / enterprise onboarding against the REAL kiorex-platform API on a private Postgres (no /api
 * stubs). One command; the global setup starts the private stack (shared launcher, own database) and seeds synthetic data through the API:
 *   PCC_PG=postgresql://postgres:postgres@127.0.0.1:<private port> npx playwright test -c playwright.providerops-real.config.ts
 */
const PORT = Number(process.env.OPS_POPS_REAL_PORT ?? 5297);
process.env.POPS_REAL_REQUIRED = "1";
const STATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "test-results/pay-control-real/.state/issuer-key.json");
const stack = (() => { try { return JSON.parse(readFileSync(STATE, "utf8")) as { issuer: string; api: string }; } catch { return { issuer: "http://localhost:4962", api: "http://localhost:4961" }; } })();
export default defineConfig({
  testDir: "./e2e", testMatch: /provider-ops-real\.spec\.ts/, globalSetup: "./e2e/provider-ops-real/global-setup.ts", globalTeardown: "./e2e/pay-control-real/global-teardown.ts", timeout: 90_000, expect: { timeout: 15_000 }, fullyParallel: false, workers: 1, reporter: [["list"]], outputDir: "./test-results/provider-ops-real/out",
  use: { channel: "chrome", trace: "retain-on-failure", screenshot: "only-on-failure", locale: "en-US", timezoneId: "Africa/Cairo", baseURL: `http://localhost:${PORT}` },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome" } }],
  webServer: { command: `npx vite --port ${PORT} --strictPort`, url: `http://localhost:${PORT}`, reuseExistingServer: false, timeout: 60_000, env: { VITE_OIDC_AUTHORITY: stack.issuer, KIORLY_API_URL: stack.api } },
});
