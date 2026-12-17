import { defineConfig, devices } from "@playwright/test";

/** Recovery crawl config (Workstream B): no webServer (the local stack is started by tools/feature-inventory/local/stack.sh), no hosted targets. */
export default defineConfig({
  testDir: ".",
  testMatch: /crawl\.spec\.ts/,
  timeout: 45 * 60_000,
  fullyParallel: true,
  workers: Number(process.env.RECOVERY_WORKERS ?? 3),
  reporter: [["list"]],
  use: { baseURL: process.env.RECOVERY_BASE_URL ?? "http://localhost:5193", trace: "off", screenshot: "off", video: "off" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
