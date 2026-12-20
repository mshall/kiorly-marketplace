import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Static (parameter-free) routes declared in App.tsx, read from source so the crawl never drifts from the app. */
export function staticRoutes(): string[] {
  const src = readFileSync(path.resolve(here, "../../src/App.tsx"), "utf8");
  const out = new Set<string>();
  // nested layouts: index routes of pay-control and provider-ops
  for (const m of src.matchAll(/<Route path="([^"*:]+)"/g)) out.add("/" + m[1]!.replace(/^\//, ""));
  for (const m of src.matchAll(/<Route path="([^"]*:[^"]*)"/g)) void m; // parameterised routes are covered by dedicated specs
  out.delete("/auth/callback");
  // nested layouts: children are mounted under their parent path, not at the top level
  for (const parent of ["pay-control", "provider-ops"]) {
    const block = src.match(new RegExp(`<Route path="${parent}"[^>]*>([\\s\\S]*?)</Route>\\s*\\n`));
    for (const m of (block?.[1] ?? "").matchAll(/<Route path="([^"*:]+)"/g)) { if (!out.has("/" + m[1]!) || m[1] === "providers") { /* keep top-level /providers (a different page) */ } out.add(`/${parent}/${m[1]}`); if (m[1] !== "providers") out.delete("/" + m[1]!); }
  }
  return [...out].filter((p) => !p.includes(":")).sort();
}

export type Mode = "empty" | "emptyarr" | "error" | "hang";
export const TOKEN = (roles: string[]) => {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64({ sub: "ux-audit", kx_roles: roles })}.x`;
};

/** Signs a fixture super admin in by writing the oidc-client-ts user into sessionStorage before the app boots. */
export async function signInFixture(page: Page, roles: string[] = ["super_admin"], opts: { lang?: string; theme?: "light" | "dark" } = {}) {
  const token = TOKEN(roles);
  const key = "oidc.user:http://localhost:4400:kiorly-ops";
  const user = { id_token: "x", access_token: token, token_type: "Bearer", scope: "openid profile", profile: { sub: "ux-audit", name: "UX Audit", kx_roles: roles }, expires_at: Math.floor(Date.now() / 1000) + 86_400 };
  await page.addInitScript(([k, v, lang, theme]) => {
    if (!sessionStorage.getItem(k as string)) sessionStorage.setItem(k as string, v as string);
    if (lang) localStorage.setItem("kx-lang", lang as string);
    if (theme) localStorage.setItem("kx-theme", theme as string);
  }, [key, JSON.stringify(user), opts.lang ?? "", opts.theme ?? ""]);
}

const EMPTY = { items: [], rows: [], data: [], results: [], records: [], list: [], total: 0, count: 0, nextCursor: null, page: 1, pageSize: 25 };

/** Answers every /api call from a fixture so a page is judged on its own states. */
export async function mockApi(page: Page, initial: Mode, log?: (url: string, status: number) => void) {
  const ctl = { mode: initial };
  await page.route(/\/api\/|\/v1\//, async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    const mode = ctl.mode;
    if (!/localhost:\d+\/(api|v1)\//.test(url)) return route.continue();
    if (mode === "hang") return; // never answers: a page must still show something useful (and never spin forever in silence)
    if (mode === "error") { log?.(url, 500); return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL", message: "Fixture failure" }) }); }
    log?.(url, 200);
    if (method !== "GET") return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    // the layout reads these as arrays whatever the mode; every other endpoint gets the object shape ("empty") or a bare array ("emptyarr")
    const path = new URL(url).pathname;
    if (/\/api\/v1\/markets$/.test(path) || mode === "emptyarr") return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(EMPTY) });
  });
  return ctl;
}

/** Opens a route and waits until it settles. A fixture shape the page cannot read (object vs bare array) is not a defect of the page, so the other shape is tried once. */
export async function gotoSettled(page: Page, ctl: { mode: Mode }, route: string) {
  const open = async () => {
    await page.goto(route, { waitUntil: "domcontentloaded" });
    await page.locator("main").first().waitFor({ timeout: 15_000 }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
    await page.waitForTimeout(400);
  };
  await open();
  const crashed = await page.locator('[data-testid="error-state"]').count();
  if (crashed && ctl.mode !== "error") { const was = ctl.mode; ctl.mode = was === "empty" ? "emptyarr" : "empty"; await open(); if (await page.locator('[data-testid="error-state"]').count()) ctl.mode = was; }
}

/** One in-page pass collecting layout and a11y facts that axe does not cover. */
export async function pageFacts(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const root = document.documentElement;
    const overflowX = root.scrollWidth - vw;
    const wide: string[] = [];
    document.querySelectorAll("main *").forEach((el) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1 && !(el as HTMLElement).closest("[data-scroll-region],.overflow-x-auto,.overflow-auto,.overflow-hidden,[role=table]")) { if (wide.length < 5) wide.push(`${el.tagName.toLowerCase()}.${(el.className?.toString?.() ?? "").slice(0, 60)}`); }
    });
    const nameOf = (el: Element) => (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || (el as HTMLElement).innerText || el.getAttribute("title") || el.querySelector("img[alt],svg title")?.getAttribute("alt") || "").trim();
    const unnamedButtons = [...document.querySelectorAll("button,[role=button],a[href]")].filter((e) => !nameOf(e)).slice(0, 8).map((e) => e.outerHTML.slice(0, 140));
    const unlabelled = [...document.querySelectorAll("input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea")].filter((e) => {
      const i = e as HTMLInputElement; if (i.getAttribute("aria-label") || i.getAttribute("aria-labelledby")) return false;
      if (i.id && document.querySelector(`label[for="${CSS.escape(i.id)}"]`)) return false;
      return !i.closest("label");
    }).slice(0, 8).map((e) => e.outerHTML.slice(0, 140));
    const small = [...document.querySelectorAll("button,a[href],[role=button],input:not([type=hidden]),select")].filter((e) => {
      const r = (e as HTMLElement).getBoundingClientRect(); if (!r.width || !r.height) return false;
      const cs = getComputedStyle(e); if (cs.visibility === "hidden" || cs.display === "none") return false;
      if (e.tagName === "A" && getComputedStyle(e).display === "inline") return false; // inline-in-text links are exempt (2.5.8)
      return r.width < 24 || r.height < 24;
    }).slice(0, 8).map((e) => { const r = (e as HTMLElement).getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)} ${e.outerHTML.slice(0, 90)}`; });
    const text = (document.querySelector("main") as HTMLElement | null)?.innerText ?? document.body.innerText;
    const rawKeys = [...new Set(text.match(/\b[a-z][A-Za-z0-9]+(?:\.[a-zA-Z0-9_]+){2,}\b/g) ?? [])].filter((k) => !/\.(com|org|net|io|json|csv|pdf|png|js)$/.test(k) && !/^\d/.test(k)).slice(0, 6);
    const legacy = /kiorex/i.test(text);
    const spinners = document.querySelectorAll('.animate-pulseline,[aria-busy="true"],[role="progressbar"]').length;
    const headings = [...document.querySelectorAll("h1")].length;
    const mains = document.querySelectorAll("main,[role=main]").length;
    return { overflowX, wide, unnamedButtons, unlabelled, small, rawKeys, legacy, spinners, headings, mains, errorBoundary: !!document.querySelector('[data-testid="error-state"]'), alerts: [...document.querySelectorAll("main [role=alert]")].map((e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").slice(0, 100)), mainText: ((document.querySelector("main") as HTMLElement | null)?.innerText ?? "").replace(/\s+/g, " ").slice(0, 220), empty: !!document.querySelector('[data-testid="empty-state"]'), textLen: text.length, dir: root.dir, lang: root.lang, title: document.title };
  });
}
