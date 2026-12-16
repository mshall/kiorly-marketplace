// Prerender the signed-out first screen of /{en,ar}/signin and /{en,ar}/welcome (3 Dec 2026, phone LCP budget 2.5 s).
//
// The SPA paints nothing until ~250 KB of JS has downloaded and run, so on a throttled phone the sign-in text appeared at ~4.6 s. After `vite build`
// this script serves dist with `vite preview`, opens each route signed out in headless Chromium, and saves what the app rendered as
// dist/prerender/<lang>/<page>.html: index.html with the snapshot in <div id="kx-prerender"> next to an empty #root. The CDN (cdn-edge spa_rewrite)
// and `vite preview` (vite.config.ts) serve that file for exactly the paths in prerender-routes.json; every other path keeps index.html.
// In the browser: an inline script inserts the snapshot once its fonts are in, or drops it for a signed-in visitor (it is the signed-out view), and main.tsx keeps the live app hidden
// until it has rendered a page heading, then swaps it in. No hydration, so nothing can mismatch. /welcome signed out is the sign-in screen with
// the "sign in to continue" note, which is exactly where the app sends a signed-out visitor.
//
// Without a Chromium (playwright install chromium) the build still succeeds and the CDN serves the plain SPA; PRERENDER_STRICT=1 makes it fail.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { withCsp } from "./csp.mjs";
import { FAMILIES, familyShell } from "./share-families.mjs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, "..");
const dist = path.join(web, "dist");
const routes = JSON.parse(readFileSync(path.join(here, "prerender-routes.json"), "utf8"));
const PORT = Number(process.env.PRERENDER_PORT ?? 5979);
const strict = process.env.PRERENDER_STRICT === "1";
const bail = (msg) => { console.warn(`[prerender] skipped: ${msg}`); process.exit(strict ? 1 : 0); };

let chromium;
try { ({ chromium } = await import("@playwright/test")); } catch { bail("@playwright/test is not installed"); }
const shell = readFileSync(path.join(dist, "index.html"), "utf8");
if (!shell.includes('<div id="root"></div>')) bail("dist/index.html has no empty #root");
const origin = shell.match(/property="og:url"\s+content="(https?:\/\/[^"/]+)/)?.[1] ?? "";

// preview WITHOUT the prerender middleware (KX_PRERENDER_OFF), so each route renders from the plain shell
const viteBin = path.join(path.dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin/vite.js"); // hoisted in the workspace
const server = spawn(process.execPath, [viteBin, "preview", "--port", String(PORT), "--strictPort"], { cwd: web, env: { ...process.env, KX_PRERENDER_OFF: "1" }, stdio: ["ignore", "pipe", "pipe"] });
const base = `http://localhost:${PORT}`;
const stop = () => { try { server.kill("SIGTERM"); } catch { /* gone */ } };
process.on("exit", stop);
for (let i = 0; ; i++) { try { if ((await fetch(base)).ok) break; } catch { /* not yet */ } if (i > 60) { stop(); bail("vite preview did not start"); } await new Promise((r) => setTimeout(r, 250)); }

let browser;
try { browser = await chromium.launch(); } catch (e) { stop(); bail(`no Chromium (${String(e.message).split("\n")[0]})`); }
try {
  for (const [route, file] of Object.entries(routes)) {
    const lang = route.split("/")[1];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: lang === "ar" ? "ar-EG" : "en-GB", reducedMotion: "reduce" });
    // a declined consent banner would only be stripped anyway; no stored theme, so the snapshot is the default (light) markup and dark mode still comes from the class on <html>
    const page = await ctx.newPage();
    await page.route("**/api/**", (r) => r.fulfill({ status: 503, body: "{}" })); // no API at build time: the screen must not depend on it
    await page.goto(base + route, { waitUntil: "load" });
    await page.locator('[data-testid="entry-continue"]').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(300);
    const { html, title, fontFiles, fontLoads } = await page.evaluate(() => {
      const root = document.getElementById("root").cloneNode(true);
      // only the page itself: no banners, toasts or scripts (each comes back with the live app)
      root.querySelectorAll('[data-testid="consent-banner"], [data-testid="deploy-version-banner"], [data-sonner-toaster], section[aria-live], script, [data-testid^="entry-note-unavailable"]').forEach((n) => n.remove());
      // the web fonts this screen painted with: preloaded and awaited by the snapshot, so it paints at the same size as the live copy that
      // replaces it (a fallback-font paint is smaller, and the larger live copy would then count as a new, later LCP)
      const fontFiles = [...new Set(performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname).filter((u) => u.endsWith(".woff2")))];
      const fontLoads = [...new Set([...document.fonts].filter((f) => f.status === "loaded").map((f) => `${f.weight} 16px "${f.family}"|${/Arabic/.test(f.family) ? "\u0627" : "a"}`))];
      return { html: root.innerHTML, title: document.title, fontFiles, fontLoads };
    });
    if (!html.includes('data-testid="entry"')) throw new Error(`${route}: the snapshot has no sign-in screen`);
    const preload = fontFiles.map((u) => `<link rel="preload" href="${u}" as="font" type="font/woff2" crossorigin />`).filter((l) => !shell.includes(l.split(" as=")[0])).join("");
    // The snapshot sits in a <template> and is inserted once its fonts are in (1.2 s at most): a fresh paint in the final font. Hiding it with CSS
    // instead does not work: Chrome never counts text that was first laid out hidden, so the live copy would become the (late) LCP.
    // A signed-in visitor gets no snapshot (it is the signed-out screen; oidc-client-ts keeps the user in sessionStorage).
    const boot = `<script>(function(){var d=document.documentElement,t=document.getElementById("kx-prerender-tpl"),p=document.getElementById("kx-prerender");if(!t||!p)return;
try{for(var i=0;i<sessionStorage.length;i++){if(/^oidc\\.user:/.test(sessionStorage.key(i)||"")){t.remove();p.remove();return;}}}catch(e){}
d.classList.add("kx-from-prerender","kx-fonts-wait");var shown=false;var show=function(){if(shown)return;shown=true;if(p.isConnected)p.appendChild(t.content);t.remove();d.classList.remove("kx-fonts-wait");};
setTimeout(show,1200);if(!document.fonts){show();return;}Promise.all(${JSON.stringify(fontLoads)}.map(function(x){var q=x.split("|");return document.fonts.load(q[0],q[1]);})).then(show,show);})();</script>`;
    // the head is the route's own language (scripts/share-families.mjs): crawlers never run the app, so /en/signin must not carry the Arabic tags
    const family = FAMILIES.find((f) => f.key === route.split("/")[2]);
    const langShell = origin && family ? familyShell(shell, { lang, family, origin }) : shell;
    const out = langShell
      .replace("</head>", `${preload}</head>`)
      .replace('<div id="root"></div>', `<template id="kx-prerender-tpl">${html}</template><div id="kx-prerender" aria-busy="true"></div>${boot}<div id="root"></div>`);
    mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
    writeFileSync(path.join(dist, file), withCsp(out, process.env)); // the snapshot adds inline scripts: their hashes join the document's policy (Kiorly Pay threat 5)
    console.log(`[prerender] ${route} -> dist/${file} (${(html.length / 1024).toFixed(1)} KB of markup; fonts ${fontFiles.map((f) => path.basename(f)).join(", ")})`);
    await ctx.close();
  }
} finally { await browser.close(); stop(); }
