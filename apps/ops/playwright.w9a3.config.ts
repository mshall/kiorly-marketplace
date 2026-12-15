import { defineConfig, devices } from "@playwright/test";

/** Wave 9 lane A3: ops pages in a real browser on a lane-private stack: Vite :5393 proxying to the private Kiorly API :4393 (e2e/scripts/w9a3-stack.sh), session injected from the real Passport login (PW_SESSION_JSON). Never :5181 (shared) nor 3000, 5173, 5175. */
export default defineConfig({
  testDir: "./e2e", testMatch: /growth-ops-pages-w9\.spec\.ts/, timeout: 120_000, expect: { timeout: 15_000 }, fullyParallel: false, workers: 1, reporter: [["list"]],
  use: { baseURL: "http://localhost:5393", trace: "retain-on-failure", screenshot: "only-on-failure", locale: "en-GB", timezoneId: "Africa/Cairo" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: { command: "npx vite --port 5393 --strictPort", url: "http://localhost:5393", reuseExistingServer: true, timeout: 90_000, env: { KIOREX_API_URL: "http://localhost:4393" } },
});
