import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Link previews (WhatsApp, Telegram, X) need ABSOLUTE og:image and og:url: __KX_SITE_URL__ in index.html becomes VITE_SITE_URL (generated from the URL registry per environment), else the production host. */
const shareOrigin = (): string => (process.env.VITE_SITE_URL?.trim() || "https://kiorex.com").replace(/\/+$/, "");
const shareTags = { name: "kx-share-origin", transformIndexHtml: (html: string) => html.replaceAll("__KX_SITE_URL__", shareOrigin()) };

/** Build id of this bundle: CI commit sha, else VITE_BUILD_ID, else the git short sha, else a dev stamp (dev stamps never show the "new version" banner). */
function resolveBuildId(): string {
  const fromEnv = (process.env.GITHUB_SHA || process.env.VITE_BUILD_ID || "").trim();
  if (fromEnv) return fromEnv.slice(0, 40);
  try { return execSync("git rev-parse --short=12 HEAD", { encoding: "utf8", cwd: import.meta.dirname, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return `dev-${Date.now()}`; }
}
const buildId = resolveBuildId();
const builtAt = new Date().toISOString();
/** Emits /build-id.json beside index.html: served no-cache (see scripts/sync-static-site.sh and the CDN behaviour), polled by the "new version" banner. */
const buildIdMarker: Plugin = { name: "kx-build-id-marker", apply: "build", generateBundle() { this.emitFile({ type: "asset", fileName: "build-id.json", source: `${JSON.stringify({ buildId, builtAt })}\n` }); } };

/** `vite preview` serves language share shells + Playwright prerenders for exactly the paths the CDN maps (cdn-edge spa_rewrite). */
const spaShellRoutes: Record<string, string> = {
  ...JSON.parse(readFileSync(path.join(import.meta.dirname, "scripts/share-routes.json"), "utf8")),
  ...JSON.parse(readFileSync(path.join(import.meta.dirname, "scripts/prerender-routes.json"), "utf8")),
};
const INFO_SLUGS = Object.keys(JSON.parse(readFileSync(path.join(import.meta.dirname, "src/info/content.en.json"), "utf8")).pages);
const servePrerender: Plugin = {
  name: "kx-serve-prerender",
  configurePreviewServer(server) {
    if (process.env.KX_PRERENDER_OFF === "1") return; // the prerender script itself renders from the plain shell
    server.middlewares.use((req, _res, next) => {
      const urlPath = (req.url ?? "").split("?")[0].replace(/\/+$/, "");
      const info = /^\/(ar|en)\/([a-z-]+)$/.exec(urlPath); // information pages (scripts/info-shells.mjs); the CDN function holds the same slug list
      const file = spaShellRoutes[urlPath] ?? (info && INFO_SLUGS.includes(info[2]!) ? `prerender/${info[1]}/${info[2]}.html` : undefined);
      if (file && existsSync(path.join(server.config.build.outDir ? path.resolve(server.config.root, server.config.build.outDir) : "dist", file))) req.url = `/${file}`;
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
      "/api": { target: process.env.KIOREX_API_URL ?? "http://localhost:4000", changeOrigin: true },
      // GRW-P1-E: public SSR pages, robots, sitemaps and their hashed assets are served by the Kiorex API (role `all`); the SPA owns everything else
      "^/(ar|en)/[a-z]{2}(/|$)": { target: process.env.KIOREX_API_URL ?? "http://localhost:4000", changeOrigin: true },
      "^/(robots\\.txt|sitemap\\.xml|sitemaps/|_p/|_site/)": { target: process.env.KIOREX_API_URL ?? "http://localhost:4000", changeOrigin: true },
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
