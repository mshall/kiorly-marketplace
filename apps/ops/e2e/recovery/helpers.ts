/**
 * Recovery crawl helpers (Workstream B). SYNTHETIC LOCAL AUTH ONLY.
 * Tokens come from tools/feature-inventory/local/local-idp.mjs (throw-away key, loopback only) and are injected into the oidc-client-ts session store of a
 * fresh browser context. Nothing here signs in to a real account and the helpers refuse any non-local base URL.
 */
import type { BrowserContext, Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const HERE = path.dirname(fileURLToPath(import.meta.url));

export const BASE = process.env.RECOVERY_BASE_URL ?? "http://localhost:5193";
export const IDP = process.env.RECOVERY_IDP_URL ?? "http://localhost:4493";
export const API_BASE = process.env.RECOVERY_API_URL ?? "http://localhost:4093";
export const CLIENT_ID = "kiorly-ops";

const isLocal = (u: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(u);
export function assertLocalOnly() {
  for (const [n, u] of [["RECOVERY_BASE_URL", BASE], ["RECOVERY_IDP_URL", IDP], ["RECOVERY_API_URL", API_BASE]] as const) {
    if (!isLocal(u)) throw new Error(`${n}=${u} is not a loopback address: the recovery crawl refuses hosted targets (use unauthenticated probes only)`);
  }
}

export type Minted = { access_token: string; sub: string; roles: string[]; expires_in: number };
export async function mintToken(roles: string[]): Promise<Minted> {
  assertLocalOnly();
  const r = await fetch(`${IDP}/mint?roles=${encodeURIComponent(roles.join(","))}&sub=${encodeURIComponent(`recovery-b-${roles.join("+")}`)}`);
  if (!r.ok) throw new Error(`mint failed ${r.status}`);
  return (await r.json()) as Minted;
}

/** Puts a signed-in oidc-client-ts user into sessionStorage before any app script runs. */
export async function injectSession(context: BrowserContext, m: Minted) {
  const now = Math.floor(Date.now() / 1000);
  const user = {
    id_token: "", session_state: null, access_token: m.access_token, token_type: "Bearer", scope: "openid profile",
    profile: { sub: m.sub, name: `Recovery ${m.roles[0]}`, kx_roles: m.roles, iss: IDP, aud: CLIENT_ID, exp: now + m.expires_in, iat: now },
    expires_at: now + m.expires_in,
  };
  const key = `oidc.user:${IDP}:${CLIENT_ID}`;
  await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem(k)) sessionStorage.setItem(k, v); } catch { /* ignore */ } }, [key, JSON.stringify(user)] as [string, string]);
}

export async function api<T = unknown>(token: string, method: string, p: string, body?: unknown): Promise<{ status: number; data: T | null }> {
  const r = await fetch(`${API_BASE}/api/v1${p}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let data: T | null = null; try { data = t ? (JSON.parse(t) as T) : null; } catch { /* not json */ }
  return { status: r.status, data };
}

export const outDir = () => path.resolve(process.env.RECOVERY_OUT ?? path.join(HERE, "../../../../Docs/recovery/evidence/B"));
export const shotsDir = () => path.resolve(process.env.RECOVERY_SHOTS ?? "/tmp/kx-recovery-B-shots");
export const ensure = (d: string) => { fs.mkdirSync(d, { recursive: true }); return d; };

export type Collected = {
  console: { type: string; text: string }[];
  pageErrors: string[];
  failed: { url: string; error: string }[];
  badResponses: { method: string; path: string; status: number; code?: string; api: boolean }[];
};
export const emptyCollected = (): Collected => ({ console: [], pageErrors: [], failed: [], badResponses: [] });

export function attachCollectors(page: Page, sink: { cur: Collected }) {
  page.on("console", (m) => { const t = m.type(); if (t === "error" || t === "warning") sink.cur.console.push({ type: t, text: m.text().slice(0, 300) }); });
  page.on("pageerror", (e) => sink.cur.pageErrors.push(String(e.message).slice(0, 300)));
  page.on("requestfailed", (r) => { const err = r.failure()?.errorText ?? "failed"; if (!/ERR_ABORTED/.test(err)) sink.cur.failed.push({ url: r.url().replace(/\?.*$/, "").slice(0, 200), error: err }); });
  page.on("response", async (res) => {
    const s = res.status(); if (s < 400) return;
    const u = new URL(res.url()); const isApi = u.pathname.startsWith("/api/");
    let code: string | undefined;
    if (isApi) { try { const j = (await res.json()) as { code?: string }; code = j?.code; } catch { /* body not json */ } }
    sink.cur.badResponses.push({ method: res.request().method(), path: u.pathname, status: s, code, api: isApi });
  });
}

/** Wait until the page stops showing loading indicators (or give up and report it). */
export async function settle(page: Page, timeoutMs = 20_000): Promise<{ stillLoading: boolean; loadingSignals: string[] }> {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  const start = Date.now();
  let signals: string[] = [];
  while (Date.now() - start < timeoutMs) {
    signals = await page.evaluate(() => {
      const main = document.querySelector("main") ?? document.body;
      const out: string[] = [];
      main.querySelectorAll('[role="status"]').forEach((e) => { const tx = (e.textContent ?? "").trim(); if (/loading|…|\.\.\./i.test(tx) || e.querySelector("svg.animate-pulseline, .animate-pulseline")) out.push(`status:${tx.slice(0, 30) || "pulseline"}`); });
      const sk = main.querySelectorAll(".animate-pulse, [data-slot='skeleton']").length; if (sk > 0) out.push(`skeleton:${sk}`);
      if (main.querySelector('[aria-busy="true"]')) out.push("aria-busy");
      return out;
    }).catch(() => ["evaluate-failed"]);
    if (signals.length === 0) { await page.waitForTimeout(400); const again = await page.evaluate(() => !!(document.querySelector("main") ?? document.body).querySelector('[role="status"] .animate-pulseline, .animate-pulse')).catch(() => false); if (!again) break; }
    await page.waitForTimeout(500);
  }
  await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
  return { stillLoading: signals.length > 0, loadingSignals: signals };
}

/** i18n top-level namespaces: a rendered token like `growth.sections.x.nav` means a key was not translated. */
export function i18nTopLevelKeys(): string[] {
  const dir = path.resolve(HERE, "../../src/i18n");
  const tops = new Set<string>();
  const add = (o: Record<string, unknown>) => Object.keys(o).forEach((k) => tops.add(k));
  add(JSON.parse(fs.readFileSync(path.join(dir, "locales/en.json"), "utf8")));
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) { try { const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); if (j.en) add(j.en); } catch { /* skip */ } }
  return [...tops].filter((k) => /^[a-zA-Z][A-Za-z0-9]*$/.test(k) && k.length > 2);
}

/** Everything we extract from a rendered page in one evaluate (no PHI: the local DB is synthetic). */
export async function inspectPage(page: Page, tops: string[]) {
  return page.evaluate((topKeys) => {
    const main = (document.querySelector("main") ?? document.body) as HTMLElement;
    const text = main.innerText ?? "";
    const full = document.body.innerText ?? "";
    const keyRe = new RegExp(`(?<![\\w./@-])(?:${topKeys.join("|")})(?:\\.[A-Za-z0-9_-]+){1,}`, "g");
    const rawKeys = [...new Set((text.match(keyRe) ?? []).filter((k) => !/\.(com|org|net|io|json|js|css|png|svg|pdf|csv)$/i.test(k)))].slice(0, 10);
    const suspectKeys = [...new Set((text.match(/(?<![\w./@-])[a-z][a-z0-9]*(?:\.[a-z][a-zA-Z0-9]*){1,4}(?![\w@-])/g) ?? []).filter((k) => /[a-z][A-Z]/.test(k) && !/^(e\.g|i\.e|www\.|node\.js|vue\.js)/i.test(k) && !/\.(com|org|net|io|json|js|css|png|svg|pdf|csv|ts|tsx|md|html)$/i.test(k)))].slice(0, 10);
    const badTokens = [...new Set((full.match(/\b(undefined|NaN|\[object Object\]|Invalid Date|null)\b/g) ?? []))];
    const kiorexText = [...new Set((full.match(/[^\n]{0,40}kiorex[^\n]{0,40}/gi) ?? []).map((s) => s.trim()))].slice(0, 6);
    const kiorexAttrs: string[] = [];
    document.querySelectorAll("a[href], img[src], img[alt], link[href], [title], [aria-label]").forEach((e) => {
      for (const a of ["href", "src", "alt", "title", "aria-label"]) { const v = e.getAttribute(a); if (v && /kiorex/i.test(v)) kiorexAttrs.push(`${e.tagName.toLowerCase()}[${a}]=${v.slice(0, 100)}`); }
    });
    const imgs = [...document.images]; const brokenImages = imgs.filter((i) => i.complete && i.naturalWidth === 0 && i.src && !i.src.startsWith("data:")).map((i) => i.src.slice(0, 120));
    const h1 = (main.querySelector("h1")?.textContent ?? "").trim().slice(0, 120);
    const h2 = (main.querySelector("h2")?.textContent ?? "").trim().slice(0, 120);
    const tabs = [...main.querySelectorAll('[role="tab"]')].filter((t) => !t.closest('[data-testid="workspace-switcher"]'));
    const rows = main.querySelectorAll("tbody tr").length;
    const zeroTokens = (text.match(/(^|\s)(0|0\.00|EGP 0|0 EGP|0%)(\s|$)/gm) ?? []).length;
    const dashTokens = (text.match(/(^|\s)[—–-](\s|$)/gm) ?? []).length;
    const sidebar = [...document.querySelectorAll('[data-testid="sidebar-nav"] a[href]')].map((a) => a.getAttribute("href") ?? "");
    return {
      path: location.pathname + location.search, title: document.title, h1, h2, textLen: text.length, textHead: text.replace(/\s+/g, " ").slice(0, 240),
      noAccess: !!document.querySelector('[data-testid="no-access-page"]'), errorState: !!main.querySelector('[data-testid="error-state"], [data-testid="boundary-error"]'),
      unavailable: !!main.querySelector('[data-testid="feature-unavailable"]'), emptyState: !!main.querySelector('[data-testid="empty-state"]'),
      alerts: [...main.querySelectorAll('[role="alert"]')].map((a) => (a.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120)).slice(0, 4),
      rawKeys, suspectKeys, badTokens, kiorexText, kiorexAttrs: [...new Set(kiorexAttrs)].slice(0, 6), brokenImages,
      tabCount: tabs.length, tabLabels: tabs.map((t) => (t.textContent ?? "").trim().slice(0, 40)).slice(0, 14), rows, zeroTokens, dashTokens,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 4,
      sidebar, workspace: document.querySelector("[data-control-workspace]")?.getAttribute("data-control-workspace") ?? null,
      envChip: document.querySelector('[data-testid="env-chip"]')?.textContent ?? null,
      lang: document.documentElement.lang, dir: document.documentElement.dir,
    };
  }, tops);
}
