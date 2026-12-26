import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import { execSync } from "node:child_process";
import path from "node:path";

/** Build id of this bundle: VITE_BUILD_ID (the checked-out commit; the deploy workflow sets it, because GITHUB_SHA is the workflow-file commit on workflow_run and can be newer), else GITHUB_SHA (plain CI), else the git short sha, else a dev stamp (dev stamps never show the "new version" banner). */
function resolveBuildId(): string {
  const fromEnv = (process.env.VITE_BUILD_ID || process.env.GITHUB_SHA || "").trim();
  if (fromEnv) return fromEnv.slice(0, 40);
  try { return execSync("git rev-parse --short=12 HEAD", { encoding: "utf8", cwd: import.meta.dirname, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return `dev-${Date.now()}`; }
}
const buildId = resolveBuildId();
const builtAt = new Date().toISOString();
/** Emits /build-id.json beside index.html: served no-cache (see scripts/sync-static-site.sh and the CDN behaviour), polled by the "new version" banner. */
const buildIdMarker: Plugin = { name: "kx-build-id-marker", apply: "build", generateBundle() { this.emitFile({ type: "asset", fileName: "build-id.json", source: `${JSON.stringify({ buildId, builtAt })}\n` }); } };

export default defineConfig({
  define: { "import.meta.env.VITE_BUILD_ID": JSON.stringify(buildId) },
  plugins: [react(), buildIdMarker],
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  server: {
    port: 5181,
    strictPort: true,
    proxy: { "/api": { target: process.env.KIORLY_API_URL ?? "http://localhost:4000", changeOrigin: true } },
  },
  preview: { port: 5181, strictPort: true },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
});
