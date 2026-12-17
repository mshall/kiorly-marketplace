import { defineConfig, devices } from "@playwright/test";

/**
 * Workstream E: UX / accessibility / responsive specs. FIXTURE_TESTED: the API is answered by page.route fixtures
 * (see e2e/ux/harness.ts), so no Passport, API or database is needed. Runs on its own port so it never collides with
 * the real-stack suites on :5181.  Run: npx playwright test -c playwright.ux.config.ts
 */
const PORT = Number(process.env.UX_PORT ?? 5191);
export default defineConfig({
  testDir: "./e2e/ux",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  outputDir: `./test-results/ux-run-${process.env.UX_MODE ?? "gate"}-${process.env.UX_WIDTH ?? "x"}`,
  use: { baseURL: `http://localhost:${PORT}`, trace: "off", locale: "en-US", timezoneId: "Africa/Cairo" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: { command: `VITE_I18N_FR_ENABLED=true VITE_I18N_ES_ENABLED=true npx vite --port ${PORT}`, url: `http://localhost:${PORT}`, reuseExistingServer: true, timeout: 90_000 },
});
