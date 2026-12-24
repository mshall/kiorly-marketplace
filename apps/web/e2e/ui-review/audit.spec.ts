import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
import { signInAs } from "./session";

/**
 * Audit pass (before and after): every patient-web route, EN and AR, desktop and phone. Writes full-page screenshots, the axe violations
 * (WCAG 2.0/2.1/2.2 A and AA), console errors and layout shift per page to e2e/ui-review/out/<label>/. The assertion is the gate the review
 * must end on: no serious or critical axe violation anywhere.
 */
const LABEL = process.env.UI_LABEL ?? "before";
const OUT = path.join(here, "out", LABEL);
const AXE = path.resolve(here, "../../../../node_modules/axe-core/axe.min.js");
const PUBLIC = ["/welcome", "/signin", "/join", "/wallet/shared/not-a-real-token", "/visit-status/not-a-real-token", "/this-page-does-not-exist"];
const SIGNED_IN = ["/", "/search", "/services", "/appointments", "/records", "/wallet", "/lab", "/lab/compare", "/lab/bookings", "/lab/orders", "/pharmacy", "/pharmacy/orders", "/telemedicine", "/care-plans", "/waitlist", "/account", "/account/addresses", "/preferences", "/passport", "/notifications", "/loyalty", "/referral", "/corporate"];
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } } as const;

async function audit(page: Page) {
  await page.addScriptTag({ path: AXE });
  return page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = r.violations.map((x: any) => ({ id: x.id, impact: x.impact, help: x.help, nodes: x.nodes.length, sample: x.nodes.slice(0, 2).map((n: any) => n.target.join(" ")) }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cls = (performance.getEntriesByType("layout-shift") as any[]).filter((e) => !e.hadRecentInput).reduce((a, e) => a + e.value, 0);
    const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    return { v, cls: Math.round(cls * 1000) / 1000, overflow, dir: document.documentElement.dir, lang: document.documentElement.lang, h1: document.querySelectorAll("h1").length };
  });
}

for (const lang of ["en", "ar"] as const) for (const [vp, size] of Object.entries(VIEWPORTS)) {
  test(`audit ${LABEL} ${lang} ${vp}`, async ({ page, browser }) => {
    mkdirSync(path.join(OUT, `${lang}-${vp}`), { recursive: true });
    const rows: unknown[] = []; const serious: string[] = [];
    const run = async (p: Page, u: string) => {
      const errors: string[] = []; p.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
      await p.goto(u); await p.waitForLoadState("networkidle").catch(() => undefined); await p.waitForTimeout(600);
      const a = await audit(p);
      const file = `${u.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home"}.png`;
      await p.screenshot({ path: path.join(OUT, `${lang}-${vp}`, file), fullPage: true });
      rows.push({ url: u, ...a, errors: [...new Set(errors)].slice(0, 5) });
      for (const x of a.v) if (x.impact === "serious" || x.impact === "critical") serious.push(`${lang} ${vp} ${u} ${x.id} (${x.impact}) ${x.sample.join(" | ")}`);
    };
    const prefs = ([l]: string[]) => { try { localStorage.setItem("kx-lang", l); } catch { /* storage unavailable */ } };
    const anon = await browser.newContext({ viewport: size, storageState: "./e2e/consent-seed.json", locale: lang === "ar" ? "ar-EG" : "en-GB" });
    const ap = await anon.newPage(); await ap.addInitScript(prefs, [lang]);
    for (const u of PUBLIC) await run(ap, u);
    await anon.close();
    await page.setViewportSize(size); await page.addInitScript(prefs, [lang]); await signInAs(page);
    for (const u of SIGNED_IN) await run(page, u);
    await page.goto("/search"); await page.waitForLoadState("networkidle").catch(() => undefined);
    const doctor = await page.locator('a[href*="/doctors/"]').first().getAttribute("href", { timeout: 15_000 }).catch(() => null); // bounded: with no provider listed the catch below applies instead of waiting out the 10 minute test timeout
    if (doctor) await run(page, doctor); // the provider profile: header, slots and the booking entry
    writeFileSync(path.join(OUT, `${lang}-${vp}.json`), JSON.stringify(rows, null, 1));
    if (LABEL !== "before") expect(serious, serious.join("\n")).toEqual([]);
    else writeFileSync(path.join(OUT, `${lang}-${vp}.serious.txt`), serious.join("\n"));
  });
}
