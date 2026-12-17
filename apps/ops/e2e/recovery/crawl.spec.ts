/**
 * Authenticated navigation crawl (Workstream B). One test per role. LOCAL ONLY (loopback guard in helpers.ts).
 *
 *   RECOVERY_ROLES=platform_owner,ops_admin npx playwright test -c e2e/recovery/playwright.recovery.config.ts
 *
 * Reads Docs/recovery/feature-inventory.json (generated: node tools/feature-inventory/generate.mjs) for the authorised route list per role, opens every route,
 * and records identity, dependent API calls, console errors, failed network requests, loading state, broken assets, legacy "kiorex" branding, i18n keys,
 * deep-link reload, back/forward, tabs and the sidebar. Evidence: Docs/recovery/evidence/B/<role>.json + screenshots in RECOVERY_SHOTS.
 */
import { test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { BASE, attachCollectors, emptyCollected, ensure, i18nTopLevelKeys, injectSession, inspectPage, mintToken, outDir, settle, shotsDir, assertLocalOnly, type Collected } from "./helpers";
import { fileURLToPath } from "node:url";
const HERE = path.dirname(fileURLToPath(import.meta.url));

const ALL_ROLES = [
  "platform_owner", "super_admin", "marketplace_super_admin", "business_super_admin", "ops_admin", "finance", "support", "growth_admin", "marketing", "sales", "legal", "hr",
  "kiorly_admin", "kiorly_ops", "kiorly_marketing", "kiorly_sales", "kiorly_finance", "kiorly_legal", "kiorly_hr", "kiorly_support", "pricing_publisher",
  "identity_provider_steward", "identity_org_steward", "identity_workforce_steward",
];
const ROLES = (process.env.RECOVERY_ROLES ? process.env.RECOVERY_ROLES.split(",") : ALL_ROLES).map((r) => r.trim()).filter(Boolean);
const INVENTORY = path.resolve(HERE, "../../../../Docs/recovery/feature-inventory.json");
type Feature = { id: string; route: string; parameterised: boolean; workspace: string | null; surface: string; navKey: string | null; rolesAllowed: string[]; apiOps: { method: string; path: string }[] };
const inv = JSON.parse(fs.readFileSync(INVENTORY, "utf8")) as { features: Feature[]; roles: { role: string; entryPath: string }[] };
const TOPS = i18nTopLevelKeys();
const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "") || "root";
const MAX_ROUTES = Number(process.env.RECOVERY_MAX_ROUTES ?? 0);
const BOGUS_ID = "recovery-nonexistent-id";

test.describe.configure({ mode: "parallel" });
test.beforeAll(() => assertLocalOnly());

for (const role of ROLES) {
  test(`crawl ${role}`, async ({ browser }, info) => {
    info.setTimeout(45 * 60_000);
    const minted = await mintToken([role]);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-GB", timezoneId: "Africa/Cairo" });
    await injectSession(context, minted);
    const page = await context.newPage();
    const sink = { cur: emptyCollected() };
    attachCollectors(page, sink);
    const shots = ensure(path.join(shotsDir(), role));
    const results: Record<string, unknown>[] = [];
    const take = (): Collected => { const c = sink.cur; sink.cur = emptyCollected(); return c; };
    const entry = inv.roles.find((r) => r.role === role)?.entryPath ?? null;

    const allowed = inv.features.filter((f) => f.rolesAllowed.includes(role) && !["/", "/auth/callback"].includes(f.route));
    const denied = inv.features.filter((f) => !f.rolesAllowed.includes(role) && !f.parameterised && !["/", "/auth/callback", "/no-access"].includes(f.route));
    const denyProbe = denied.filter((_, i) => i % Math.max(1, Math.floor(denied.length / 8)) === 0).slice(0, 8);
    let plan = [
      ...allowed.map((f) => ({ f, expect: "allow" as const, url: f.route.replace(/:[A-Za-z]+/g, BOGUS_ID) })),
      ...denyProbe.map((f) => ({ f, expect: "deny" as const, url: f.route })),
    ];
    if (MAX_ROUTES > 0) plan = plan.slice(0, MAX_ROUTES);

    // entry redirect from "/"
    take();
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" }).catch(() => {});
    const s0 = await settle(page, 20_000);
    const rootInfo = await inspectPage(page, TOPS);
    results.push({ kind: "entry", url: "/", expectedEntry: entry, finalPath: rootInfo.path, h1: rootInfo.h1, stillLoading: s0.stillLoading, collected: take() });

    for (const item of plan) {
      const rec: Record<string, unknown> = { kind: "route", featureId: item.f.id, route: item.f.route, url: item.url, expect: item.expect, workspace: item.f.workspace, surface: item.f.surface, navKey: item.f.navKey, probeBogusId: item.f.parameterised };
      const t0 = Date.now();
      try {
        take();
        const resp = await page.goto(`${BASE}${item.url}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
        rec.docStatus = resp?.status() ?? null;
        const st = await settle(page);
        rec.stillLoading = st.stillLoading; rec.loadingSignals = st.loadingSignals;
        const view = await inspectPage(page, TOPS);
        rec.view = view;
        rec.collected = take();
        rec.loadMs = Date.now() - t0;
        await page.screenshot({ path: path.join(shots, `${slug(item.url)}.png`) }).catch(() => {});
        rec.screenshot = `${role}/${slug(item.url)}.png`;

        // deep-link reload
        take();
        await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        const st2 = await settle(page, 15_000);
        const v2 = await inspectPage(page, TOPS);
        rec.reload = { path: v2.path, h1: v2.h1, noAccess: v2.noAccess, errorState: v2.errorState, stillLoading: st2.stillLoading, sameIdentity: v2.path === view.path && v2.h1 === view.h1, collected: take() };

        // tabs (read-only: tab clicks only)
        if (item.expect === "allow" && view.tabCount > 0 && !view.noAccess) {
          const tabResults: Record<string, unknown>[] = [];
          const tabs = page.locator('main [role="tab"]').filter({ hasNot: page.locator('[data-testid="workspace-switcher"]') });
          const n = Math.min(await tabs.count(), 10);
          for (let i = 0; i < n; i++) {
            const tab = tabs.nth(i);
            const label = ((await tab.textContent().catch(() => "")) ?? "").trim().slice(0, 40);
            take();
            const before = await page.evaluate(() => (document.querySelector("main")?.innerText ?? "").length);
            const clicked = await tab.click({ timeout: 4000 }).then(() => true).catch(() => false);
            if (!clicked) { tabResults.push({ label, clicked: false }); continue; }
            await page.waitForTimeout(700); const stt = await settle(page, 8000);
            const after = await page.evaluate(() => ({ len: (document.querySelector("main")?.innerText ?? "").length, err: !!document.querySelector('main [data-testid="error-state"]') }));
            const sel = await tab.getAttribute("aria-selected").catch(() => null);
            tabResults.push({ label, clicked: true, selected: sel, lenBefore: before, lenAfter: after.len, errorState: after.err, stillLoading: stt.stillLoading, collected: take() });
          }
          rec.tabs = tabResults;
        }
      } catch (e) {
        rec.crashed = String((e as Error).message).slice(0, 300);
        rec.collected = take();
      }
      results.push(rec);
    }

    // back / forward on the first 6 allowed concrete routes
    const bf: Record<string, unknown>[] = [];
    const concrete = allowed.filter((f) => !f.parameterised).slice(0, 7);
    for (let i = 0; i + 1 < concrete.length; i++) {
      const a = concrete[i], b = concrete[i + 1];
      try {
        await page.goto(`${BASE}${a.route}`, { waitUntil: "domcontentloaded" }); await settle(page, 8000);
        await page.goto(`${BASE}${b.route}`, { waitUntil: "domcontentloaded" }); await settle(page, 8000);
        await page.goBack({ waitUntil: "domcontentloaded" }); await settle(page, 8000);
        const back = await inspectPage(page, TOPS);
        await page.goForward({ waitUntil: "domcontentloaded" }); await settle(page, 8000);
        const fwd = await inspectPage(page, TOPS);
        bf.push({ a: a.route, b: b.route, backPath: back.path, backOk: back.path === a.route, backNoAccess: back.noAccess, fwdPath: fwd.path, fwdOk: fwd.path === b.route });
      } catch (e) { bf.push({ a: a.route, b: b.route, crashed: String((e as Error).message).slice(0, 200) }); }
    }

    // sidebar per workspace: expected vs rendered, then click every link
    const nav: Record<string, unknown>[] = [];
    for (const ws of ["global", "marketplace", "business"] as const) {
      try {
        await page.goto(`${BASE}/home`, { waitUntil: "domcontentloaded" }); await settle(page, 10_000);
        const btn = page.locator(`[data-testid="workspace-${ws}"]`);
        if ((await btn.count()) === 0) { nav.push({ workspace: ws, offered: false }); continue; }
        await btn.click(); await page.waitForTimeout(500);
        const hrefs = (await page.evaluate(() => [...document.querySelectorAll('[data-testid="sidebar-nav"] a[href]')].map((a) => a.getAttribute("href") ?? ""))).filter((h) => h && h !== "/home");
        const expected = inv.features.filter((f) => f.surface === "sidebar" && (f.workspace === ws || f.workspace === null) && f.rolesAllowed.includes(role)).map((f) => f.route);
        const nonGrowth = hrefs.filter((h) => !h.startsWith("/growth"));
        const clicks: Record<string, unknown>[] = [];
        for (const h of hrefs.slice(0, 60)) {
          take();
          const a = page.locator(`[data-testid="sidebar-nav"] a[href="${h}"]`).first();
          if ((await a.count()) === 0) continue;
          await a.click({ timeout: 5000 }).catch(() => {});
          const stn = await settle(page, 12_000);
          const v = await inspectPage(page, TOPS);
          clicks.push({ href: h, finalPath: v.path.split("?")[0], arrived: v.path.split("?")[0] === h, noAccess: v.noAccess, errorState: v.errorState, stillLoading: stn.stillLoading, h1: v.h1, collected: take() });
        }
        nav.push({ workspace: ws, offered: true, sidebarCount: hrefs.length, missingFromSidebar: expected.filter((r) => !nonGrowth.includes(r)), unexpectedInSidebar: nonGrowth.filter((h) => !expected.includes(h)), clicks });
      } catch (e) { nav.push({ workspace: ws, crashed: String((e as Error).message).slice(0, 200) }); }
    }

    const out = { role, base: BASE, startedAt: new Date().toISOString(), tokenRoles: minted.roles, plan: { allowed: allowed.length, denyProbes: denyProbe.length, crawled: plan.length }, results, backForward: bf, sidebar: nav };
    ensure(outDir());
    fs.writeFileSync(path.join(outDir(), `${role}.json`), JSON.stringify(out, null, 1));
    await context.close();
  });
}
