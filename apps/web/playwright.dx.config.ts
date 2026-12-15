import { defineConfig, devices } from "@playwright/test";

/**
 * Diagnostics patient flows (lab compare, orders, Pay sandbox, wallet results, telemedicine and external orders, flag OFF, EN/AR, mobile and desktop) on a PRIVATE stack:
 * Passport :4930, Kiorly API :4933 on database dx_kiorex, fake Clinic and Lab, web :5930 (started below). Never :5180, :4000 or :4400.
 *   node e2e/dx/stack.mjs up && npx playwright test -c playwright.dx.config.ts ; node e2e/dx/stack.mjs down
 */
export default defineConfig({
  testDir: "./e2e/dx", testMatch: /.*\.spec\.ts/, timeout: 120_000, expect: { timeout: 15_000 }, fullyParallel: false, workers: 1, reporter: [["list"]],
  use: { baseURL: "http://localhost:5930", storageState: "./e2e/consent-seed.json", trace: "retain-on-failure", screenshot: "only-on-failure", locale: "en-GB", timezoneId: "Africa/Cairo" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: { command: "npx vite --port 5930 --strictPort", url: "http://localhost:5930", reuseExistingServer: true, timeout: 90_000, env: { KIOREX_API_URL: "http://localhost:4933", VITE_OIDC_AUTHORITY: "http://localhost:4930" } },
});
