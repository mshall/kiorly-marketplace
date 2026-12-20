#!/usr/bin/env node
/**
 * UNAUTHENTICATED probe of a hosted Control Center (Workstream B). No credentials, no sign-in, GET/HEAD only.
 *   node tools/feature-inventory/probe-hosted.mjs https://admin.test.kiorly.com [out.json]
 * Records: HTTP status/redirects/headers (cache, security, version), build-id marker, whether unknown routes answer 200 (SPA fallback), unauthenticated API answers,
 * and a grep of every JS/CSS bundle chunk for legacy "kiorex" strings (classified: user-visible vs technical identifier) and baked-in VITE_* values.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const base = (process.argv[2] ?? "https://admin.test.kiorly.com").replace(/\/$/, "");
if (!/^https:\/\/admin(\.[a-z0-9-]+)*\.kiorly\.com$/.test(base)) { console.error("refusing: only admin.*.kiorly.com hosts"); process.exit(2); }
const outFile = process.argv[3] ?? path.resolve(new URL("../../Docs/recovery/evidence/B/hosted-unauth-probe.json", import.meta.url).pathname);

const get = async (p, init = {}) => { const r = await fetch(base + p, { redirect: "manual", ...init }); return r; };
const headersOf = (r) => Object.fromEntries([...r.headers.entries()].filter(([k]) => /^(content-type|cache-control|server|x-cache|via|etag|last-modified|x-frame-options|strict-transport-security|content-security-policy|content-security-policy-report-only|x-content-type-options|referrer-policy|permissions-policy|x-robots-tag|location|x-amz-version-id|x-kx-|x-build|x-commit|x-version)/i.test(k)));

const probe = { target: base, probedAt: new Date().toISOString(), note: "unauthenticated GET only", routes: [], headers: {}, api: [], bundle: {} };
const root = await get("/");
probe.headers = { status: root.status, ...headersOf(root) };
const html = await root.text();
probe.title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? null;
probe.kiorexInHtml = [...html.matchAll(/[^\n]*kiorex[^\n]*/gi)].map((m) => m[0].trim().slice(0, 160));
try { probe.buildId = await (await get("/build-id.json")).json(); } catch { probe.buildId = null; }
const csp = probe.headers["content-security-policy"] ?? probe.headers["content-security-policy-report-only"] ?? "";
probe.csp = { enforced: !!probe.headers["content-security-policy"], reportOnly: !!probe.headers["content-security-policy-report-only"], legacyKiorexHosts: [...new Set(csp.match(/https:\/\/[a-z0-9.-]*kiorex\.[a-z]+/g) ?? [])] };

for (const p of ["/executive", "/control-center/providers", "/flags", "/growth", "/definitely-not-a-route", "/assets/does-not-exist.js", "/robots.txt", "/manifest.webmanifest", "/favicon.svg", "/pwa/icon-192.png", "/og-image.png", "/fonts/plus-jakarta-sans-600.woff2"]) {
  const r = await get(p); const ct = r.headers.get("content-type");
  probe.routes.push({ path: p, status: r.status, contentType: ct, location: r.headers.get("location"), bytes: (await r.arrayBuffer()).byteLength });
}
for (const [m, p] of [["GET", "/api/v1/health/live"], ["GET", "/api/v1/admin/internal/me"], ["GET", "/api/v1/admin/flags"], ["GET", "/api/v1/admin/kiorly-plans"]]) {
  const r = await get(p, { method: m }); let body = ""; try { body = (await r.text()).slice(0, 160); } catch { /* */ }
  probe.api.push({ method: m, path: p, status: r.status, contentType: r.headers.get("content-type"), body: /<html/i.test(body) ? "(html)" : body });
}

// bundle grep
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kxb-bundle-"));
const queue = new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1])); const done = new Map();
while (queue.size) {
  const p = queue.values().next().value; queue.delete(p); if (done.has(p)) continue;
  const r = await get(p); if (r.status !== 200) { done.set(p, null); probe.bundle.missingAssets = [...(probe.bundle.missingAssets ?? []), `${p} ${r.status}`]; continue; }
  const buf = Buffer.from(await r.arrayBuffer()); done.set(p, buf); fs.writeFileSync(path.join(dir, path.basename(p)), buf);
  if (p.endsWith(".js")) for (const m of buf.toString("utf8").matchAll(/["'`]\.?\/?(?:assets\/)?([A-Za-z0-9_.-]+\.(?:js|css))["'`]/g)) { const q = `/assets/${m[1]}`; if (!done.has(q)) queue.add(q); }
}
const TECH = /^(kiorex-ops|kiorex-web|kiorex-mobile|kiorex-account|kiorex-marketplace|X-Kiorly-Market|urn:kiorex:acr:mfa|KIOREX(_[A-Z_]+)*|kiorex|kiorex:)$/;
const hits = new Map(); const hosts = new Map(); const vite = new Set();
for (const [p, buf] of done) {
  if (!buf) continue; const t = buf.toString("utf8");
  for (const m of t.matchAll(/(["'`])([^"'`\n]{0,160}kiorex[^"'`\n]{0,160})\1/gi)) { const s = m[2]; (hits.get(s) ?? hits.set(s, new Set()).get(s)).add(path.basename(p).split("-")[0]); }
  for (const m of t.matchAll(/https?:\/\/[a-z0-9.-]*kiorex\.[a-z]+[A-Za-z0-9/._-]*/gi)) hosts.set(m[0], (hosts.get(m[0]) ?? 0) + 1);
  for (const m of t.matchAll(/(VITE_[A-Z0-9_]+):`([^`]*)`/g)) vite.add(`${m[1]}=${m[2].slice(0, 80)}`);
}
const classify = (s) => (TECH.test(s) ? "technical-identifier" : /[{}();=]/.test(s) ? "minified-code-fragment" : /^[a-z]+(\.[A-Za-z0-9]+)+$/.test(s) || /^[A-Za-z]*kiorex[A-Za-z]*$/i.test(s) ? "i18n-key-or-code-identifier" : /\$\{|\.csv|^kiorex-/.test(s) ? "file-or-dynamic-name" : "needs-review");
probe.bundle = { ...probe.bundle, chunksFetched: [...done.values()].filter(Boolean).length, bytes: [...done.values()].filter(Boolean).reduce((s, b) => s + b.length, 0), kiorexStrings: [...hits.entries()].map(([s, f]) => ({ text: s.slice(0, 160), chunks: [...f].slice(0, 4), class: classify(s) })).sort((a, b) => a.class.localeCompare(b.class)), kiorexHosts: Object.fromEntries(hosts), bakedViteValues: [...vite].sort() };
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(probe, null, 1) + "\n");
console.log(JSON.stringify({ out: outFile, buildId: probe.buildId, csp: probe.csp, chunks: probe.bundle.chunksFetched, kiorexStrings: probe.bundle.kiorexStrings.length, needsReview: probe.bundle.kiorexStrings.filter((x) => x.class === "needs-review").length, hosts: probe.bundle.kiorexHosts }, null, 1));
