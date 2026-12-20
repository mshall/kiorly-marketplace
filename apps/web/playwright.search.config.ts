import { defineConfig, devices } from "@playwright/test";

/**
 * Depth Master T01 + 05: search availability, intent chips and empty states in a real browser on a PRIVATE vite server (port 5395); the API is answered at the network layer, so no database, API or Passport is needed.
 *   npx playwright test -c playwright.search.config.ts
 */
export default defineConfig({
  testDir: "./e2e/search", testMatch: /.*\.spec\.ts/, timeout: 90_000, expect: { timeout: 15_000 }, fullyParallel: false, workers: 1, reporter: [["list"]],
  use: { baseURL: "http://localhost:5395", storageState: "./e2e/consent-seed.json", trace: "retain-on-failure", locale: "ar-EG", timezoneId: "Africa/Cairo" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: { command: "npx vite --port 5395 --strictPort", url: "http://localhost:5395", reuseExistingServer: false, timeout: 90_000, env: { KIORLY_API_URL: "http://localhost:4999", VITE_OIDC_AUTHORITY: "http://localhost:4998" } },
});
