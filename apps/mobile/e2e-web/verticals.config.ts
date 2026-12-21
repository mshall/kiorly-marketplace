import { defineConfig } from "@playwright/test";

/**
 * Hermetic vertical flows (verticals-*.spec.ts) of the patient app: the web export built with EXPO_PUBLIC_API_URL=http://kiorly.mock.test and
 * EXPO_PUBLIC_OIDC_ISSUER=http://passport.mock.test, every API answer served by Playwright routes, the Passport session seeded in storage.
 * No backend, no credentials. Screenshots (EN and AR) land in SHOTS_DIR (default ../docs-screenshots/verticals).
 */
const executablePath = process.env.CHROMIUM_PATH ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const port = Number(process.env.PORT ?? 8094);
export default defineConfig({
  testDir: ".", testMatch: /verticals-.*\.spec\.ts/, timeout: 60_000, expect: { timeout: 15_000 }, workers: 1, fullyParallel: false, retries: 0,
  reporter: [["list"]], outputDir: "./test-results/verticals",
  webServer: { command: `node serve.mjs ${process.env.WEB_DIR ?? "/private/tmp/claude-501/kiorly-web-mock"} ${port}`, port, reuseExistingServer: true },
  use: { baseURL: `http://localhost:${port}`, viewport: { width: 390, height: 844 }, locale: "en-US", launchOptions: { executablePath } },
});
