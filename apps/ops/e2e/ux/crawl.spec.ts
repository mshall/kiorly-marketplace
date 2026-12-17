import { test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { gotoSettled, mockApi, pageFacts, signInFixture, staticRoutes, type Mode } from "./harness";

/** Audit crawl (not a gate): writes test-results/ux/crawl-<mode>-<width>.json. The gate specs assert fixed defects only. */
const MODE = (process.env.UX_MODE ?? "empty") as Mode;
const WIDTH = Number(process.env.UX_WIDTH ?? 1440);
const LANG = process.env.UX_LANG ?? "";
const THEME = (process.env.UX_THEME ?? "") as "" | "dark";
const ROUTES = process.env.UX_ROUTES ? process.env.UX_ROUTES.split(",") : staticRoutes();
const AXE = process.env.UX_AXE !== "0";

test(`crawl ${MODE} @${WIDTH} ${LANG}${THEME}`, async ({ page }) => {
  test.setTimeout(ROUTES.length * 25_000 + 60_000);
  await page.setViewportSize({ width: WIDTH, height: WIDTH < 800 ? 800 : 900 });
  await signInFixture(page, ["super_admin"], { lang: LANG, theme: THEME || undefined });
  const calls: string[] = [];
  const ctl = await mockApi(page, MODE, (u, s) => calls.push(`${s} ${new URL(u).pathname}`));
  const out: Record<string, unknown>[] = [];
  const file = `ux-results/crawl-${MODE}-${WIDTH}${LANG ? "-" + LANG : ""}${THEME ? "-dark" : ""}.json`;
  mkdirSync("ux-results", { recursive: true });
  const flush = () => writeFileSync(file.replace(".json", ".partial.json"), JSON.stringify(out, null, 1));
  const consoleErrs: string[] = [];
  const pageErrs: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrs.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => pageErrs.push(String(e).slice(0, 200)));
  for (const route of ROUTES) {
    consoleErrs.length = 0; pageErrs.length = 0; calls.length = 0;
    const t0 = Date.now();
    try {
      if (MODE === "empty" || MODE === "emptyarr") await gotoSettled(page, ctl, route);
      else {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await page.locator("main").first().waitFor({ timeout: 15_000 }).catch(() => {});
        if (MODE === "error") await page.locator("main [role=alert]").first().waitFor({ timeout: 14_000 }).catch(() => {});
        await page.waitForTimeout(MODE === "hang" ? 8000 : 700);
      }
      const facts = await pageFacts(page);
      let axe: unknown[] = [];
      if (AXE) {
        const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze().catch(() => null);
        axe = (r?.violations ?? []).map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0]?.html.slice(0, 120), target: v.nodes[0]?.target?.join(" ") }));
      }
      out.push({ route, shape: ctl.mode, finalPath: new URL(page.url()).pathname, ms: Date.now() - t0, ...facts, axe, consoleErrs: [...new Set(consoleErrs)].slice(0, 4), pageErrs: [...pageErrs] });
    } catch (e) { out.push({ route, fatal: String(e).slice(0, 200) }); }
    flush(); // incremental: a timeout must not lose what was measured
  }
  flush();
  writeFileSync(file, JSON.stringify(out, null, 1));
});
