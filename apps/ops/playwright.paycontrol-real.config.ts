import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

/**
 * Kiorly Pay WS6 Payment Control Center against the REAL kiorex-platform API and a private Postgres (no /api stubs). One command; the global setup recreates
 * the database, starts the API (e2e/pay-control-real/stack.mjs) and seeds pay-core's fixtures through the API (seed.cts); the teardown stops it:
 *   PCC_PG=postgresql://postgres:postgres@127.0.0.1:<private port> npx playwright test -c playwright.paycontrol-real.config.ts
 * PCC_REBUILD=1 compiles the API again; PCC_KEEP=1 leaves the stack up afterwards.
 * The console runs in Vite with /api proxied to the private API; sign-in is a token from the stack's local issuer, which the API verifies by JWKS.
 */
const PORT = Number(process.env.OPS_PCC_REAL_PORT ?? 5296);
process.env.PCC_REAL_REQUIRED = "1"; // this config exists to run against the stack: a missing stack fails instead of skipping
const STATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "test-results/pay-control-real/.state/issuer-key.json");
const stack = (() => { try { return JSON.parse(readFileSync(STATE, "utf8")) as { issuer: string; api: string }; } catch { return { issuer: "http://localhost:4962", api: "http://localhost:4961" }; } })();
export default defineConfig({
  testDir: "./e2e", testMatch: /pay-control-real\.spec\.ts/, globalSetup: "./e2e/pay-control-real/global-setup.ts", globalTeardown: "./e2e/pay-control-real/global-teardown.ts", timeout: 90_000, expect: { timeout: 15_000 }, fullyParallel: false, workers: 1, reporter: [["list"]], outputDir: "./test-results/pay-control-real/out",
  use: { channel: "chrome", trace: "retain-on-failure", screenshot: "only-on-failure", locale: "en-US", timezoneId: "Africa/Cairo", baseURL: `http://localhost:${PORT}` },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome" } }],
  webServer: { command: `npx vite --port ${PORT} --strictPort`, url: `http://localhost:${PORT}`, reuseExistingServer: false, timeout: 60_000, env: { VITE_OIDC_AUTHORITY: stack.issuer, KIORLY_API_URL: stack.api } },
});
