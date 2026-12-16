// Language-specific SPA shells so link-preview crawlers (WhatsApp, Telegram, X, Facebook, LinkedIn: no JavaScript) get the right language from the URL.
// Runs after `vite build` (CSP already applied). Writes dist/prerender/<lang>/home.html (also the fallback for every other prefixed path), the sign-in and
// welcome fallbacks (scripts/prerender.mjs replaces them with the rendered first screen when Chromium is available) and one shell per link family
// (scripts/share-families.mjs). Head only: no Playwright. The edge (edge/spa-rewrite.js) picks the file from the URL.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildShareFiles } from "./share-families.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../dist");
const indexPath = path.join(dist, "index.html");
if (!existsSync(indexPath)) {
  console.warn("[share-shells] skipped: dist/index.html missing");
  process.exit(0);
}
const shell = readFileSync(indexPath, "utf8");
const origin = shell.match(/property="og:url"\s+content="(https?:\/\/[^"/]+)/)?.[1] ?? "";
if (!origin) {
  console.warn("[share-shells] skipped: the build has no site origin (set VITE_SITE_URL)");
  process.exit(0);
}
const files = buildShareFiles(shell, origin);
for (const [file, html] of Object.entries(files)) {
  const out = path.join(dist, file);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, html);
}
console.log(`[share-shells] ${Object.keys(files).length} language shells (home, sign-in, welcome, link families) x 2 languages`);
