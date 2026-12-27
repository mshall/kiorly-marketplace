import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { shareOrigin } from "./scripts/share-origin.mjs";

/** Link previews need ABSOLUTE og:image and og:url — see scripts/share-origin.mjs (VITE_SITE_URL / KX_ENV → Kiorly hosts). */
const shareTags = { name: "kx-share-origin", transformIndexHtml: (html: string) => html.replaceAll("__KX_SITE_URL__", shareOrigin()) };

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

/** `vite preview` runs the very CloudFront Function the CDN runs (edge/spa-rewrite.js): language share shells, information pages, link families, ?lang= redirects. */
const edgeHandler = (await import("./edge/load-handler.mjs")).loadEdgeHandler();
const servePrerender: Plugin = {
  name: "kx-serve-prerender",
  configurePreviewServer(server) {
    if (process.env.KX_PRERENDER_OFF === "1") return; // the prerender script itself renders from the plain shell
    const outDir = server.config.build.outDir ? path.resolve(server.config.root, server.config.build.outDir) : "dist";
    server.middlewares.use((req, res, next) => {
      const u = new URL(req.url ?? "/", "http://preview.local");
      const querystring: Record<string, { value: string }> = {};
      for (const [k, v] of u.searchParams) querystring[k] = { value: v };
      const out = edgeHandler({ request: { uri: u.pathname, querystring } });
      if (out.statusCode) { res.statusCode = out.statusCode; res.setHeader("location", out.headers?.location?.value ?? "/"); res.end(); return; }
      if (out.uri?.startsWith("/prerender/") && existsSync(path.join(outDir, out.uri))) req.url = out.uri;
      next();
    });
  },
};

/** Kiorly Pay threat 5: the document's Content-Security-Policy, with the hash of each inline script, written into the built index.html (scripts/csp.mjs). Not in dev (Vite's dev server injects its own inline code). */
const contentSecurityPolicy: Plugin = { name: "kx-csp", apply: "build", transformIndexHtml: { order: "post", handler: async (html: string) => (await import("./scripts/csp.mjs")).withCsp(html, process.env) } };

// Health Twin 3D (E51) is a private package that this public repository never contains. scripts/build-kx-test-web.sh
// installs it for the kx-test deploy; every other build has no package and gets the empty stub.
const healthTwinDir = path.resolve(import.meta.dirname, "node_modules/@kiorex/health-twin");
const healthTwin = process.env.VITE_HEALTH_TWIN === "1" && existsSync(path.join(healthTwinDir, "package.json"));
const healthTwinPlugins = healthTwin ? [(await import(pathToFileURL(path.join(healthTwinDir, "vite-plugin.mjs")).href)).default()] : [];

export default defineConfig({
  define: { "import.meta.env.VITE_BUILD_ID": JSON.stringify(buildId), "import.meta.env.VITE_HEALTH_TWIN": JSON.stringify(healthTwin ? "1" : "") },
  plugins: [react(), shareTags, buildIdMarker, servePrerender, contentSecurityPolicy, ...healthTwinPlugins],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "virtual:health-twin-page": path.resolve(import.meta.dirname, healthTwin ? "src/features/health-twin/HealthTwinPage.tsx" : "src/health-twin-stub.ts"),
    },
  },
  // maplibre-gl 6 spawns its ESM worker via import.meta.url: pre-bundling moves the module and breaks that URL ("Worker failed to load", blank map in dev)
  optimizeDeps: { exclude: ["maplibre-gl"] },
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      "/api": { target: process.env.KIORLY_API_URL ?? "http://localhost:4000", changeOrigin: true },
      // GRW-P1-E: public SSR pages, robots, sitemaps and their hashed assets are served by the Kiorly API (role `all`); the SPA owns everything else
      "^/(ar|en|fr|es)/[a-z]{2}(/|$)": { target: process.env.KIORLY_API_URL ?? "http://localhost:4000", changeOrigin: true },
      "^/(robots\\.txt|sitemap\\.xml|sitemaps/|_p/|_site/)": { target: process.env.KIORLY_API_URL ?? "http://localhost:4000", changeOrigin: true },
    },
  },
  preview: { port: 5180, strictPort: true },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
});
