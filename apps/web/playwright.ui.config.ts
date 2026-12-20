import { defineConfig, devices } from "@playwright/test";

/**
 * Patient-web UI/UX review on the PRIVATE stack (e2e/ui-review/private-stack.mjs): API :4977, local issuer :4978, web :5977 (started by the stack
 * notes, reused here). Never :5180, :4000, :4400 or the shared database.
 *   UI_PG=… node e2e/ui-review/private-stack.mjs up && npx playwright test -c playwright.ui.config.ts
 */
export default defineConfig({
  testDir: "./e2e/ui-review", testMatch: /(audit|journeys)\.spec\.ts/, timeout: 600_000, expect: { timeout: 15_000 }, fullyParallel: false, workers: 1, reporter: [["list"]],
  use: { baseURL: "http://localhost:5977", storageState: "./e2e/consent-seed.json", trace: "retain-on-failure", locale: "en-GB", timezoneId: "Africa/Cairo" },
  // Chromium by default; the cross-browser workflow sets UI_BROWSERS=firefox or webkit (their binaries are installed there).
  projects: (process.env.UI_BROWSERS ?? "chromium").split(",").map((name) => ({ name, use: { ...devices[({ chromium: "Desktop Chrome", firefox: "Desktop Firefox", webkit: "Desktop Safari" } as Record<string, string>)[name]!] } })),
  webServer: { command: "npx vite --port 5977 --strictPort", url: "http://localhost:5977", reuseExistingServer: true, timeout: 90_000, env: { KIORLY_API_URL: "http://localhost:4977", VITE_OIDC_AUTHORITY: "http://localhost:4978" } },
});
