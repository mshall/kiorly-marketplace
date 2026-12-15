import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * OB-19 onboarding funnel and OB-36 provider success in the ops console, in a real browser against the real Kiorly API on a private stack (synthetic data):
 * the funnel with segments and small-cell suppression, live gauges, the token-scoped metrics scrape; provider success evaluation, health scores, recording
 * consent, opt-out, reminders locked by default, effectiveness. EN and AR (RTL), 1280 and 390 px, axe serious and critical = 0, no horizontal overflow.
 * Run: OBK_PG=postgresql://postgres:postgres@127.0.0.1:<private port> node e2e/onboarding-success/stack.mjs up && npx playwright test -c e2e/onboarding-success/playwright.config.ts
 */
const PASSPORT = process.env.KX_OBK_PASSPORT ?? "http://localhost:4761";
const API = process.env.KX_OBK_API ?? "http://localhost:4762";
const SHOTS = process.env.SHOTS_DIR ?? path.resolve(process.cwd(), "e2e/onboarding-success/.state/shots"); mkdirSync(SHOTS, { recursive: true });
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].filter(Boolean).find((p) => existsSync(p!));

async function open(browser: Browser, route: string, o: { lang?: "en" | "ar"; width?: number; dark?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1280, height: 900 }, locale: o.lang === "ar" ? "ar-EG" : "en-GB", timezoneId: "Africa/Cairo", colorScheme: o.dark ? "dark" : "light" });
  const page = await ctx.newPage();
  await (await fetch(`${PASSPORT}/switch?user=ops`)).json();
  await page.addInitScript(([l]) => { try { localStorage.setItem("kx-lang", l!); } catch { /* none */ } }, [o.lang ?? "en"]);
  await page.goto(route);
  return page;
}
async function axeSerious(page: Page, selector: string) {
  await page.emulateMedia({ reducedMotion: "reduce" }); await page.waitForTimeout(500);
  await page.addScriptTag({ path: AXE! });
  return page.evaluate(async (sel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (window as any).axe.run(document.querySelector(sel), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return r.violations.filter((v: any) => v.impact === "serious" || v.impact === "critical").map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`);
  }, selector);
}
const noOverflow = async (page: Page, where: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where} overflows horizontally`).toBeLessThanOrEqual(1);

test.describe.configure({ mode: "serial" });

test("OB-19 funnel: totals, times, segments with small cells hidden, filter, live gauges; aggregates only; axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await open(browser, "/onboarding-kpis");
  await expect(page.getByTestId("ops-onboarding-kpis")).toBeVisible({ timeout: 40_000 });
  const funnel = page.getByTestId("obk-funnel");
  await expect(funnel).toContainText("Started"); await expect(funnel).toContainText("18");
  await expect(page.getByText("Straight-through").first()).toBeVisible();
  // vertical: CLINIC (7) and PHARMACY (4)... below 5 is hidden
  const table = page.getByTestId("obk-segments");
  await expect(table.getByRole("row", { name: /CLINIC/ })).toContainText("7");
  await expect(table.getByRole("row", { name: /PHARMACY/ })).toContainText("hidden");
  await expect(page.getByTestId("obk-live")).toContainText("Manual review queue");
  expect(await page.content()).not.toMatch(/org_e2e_|pap_e2e_/);
  expect(await axeSerious(page, "[data-testid='ops-onboarding-kpis']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "onboarding-funnel-en.png"), fullPage: true });
  await page.getByTestId("obk-seg-channel").click();
  await expect(table.getByRole("row", { name: /OPS_ASSISTED/ })).toContainText("18");
  await page.getByRole("button", { name: /Filter: OPS_ASSISTED/ }).click();
  await expect(funnel).toContainText("18");
  // the token-scoped scrape for the CloudWatch alarms
  const r = await fetch(`${API}/api/v1/onboarding/metrics.prom`, { headers: { authorization: "Bearer e2e-onboarding-metrics-token-0123456789abcdef" } });
  expect(r.status).toBe(200);
  expect(await r.text()).toMatch(/kiorex_onboarding_manual_review_queue 1/);
});

test("OB-19 in Arabic on a phone: right-to-left, no horizontal overflow, axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await open(browser, "/onboarding-kpis", { lang: "ar", width: 390, dark: true });
  await expect(page.getByTestId("ops-onboarding-kpis")).toBeVisible({ timeout: 40_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("مسار الانضمام");
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  await noOverflow(page, "onboarding funnel ar 390");
  expect(await axeSerious(page, "[data-testid='ops-onboarding-kpis']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "onboarding-funnel-ar-390-dark.png"), fullPage: true });
});

test("OB-36 provider success: evaluate, health scores, reminders locked by default, record consent with its source, opt-out, effectiveness; axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await open(browser, "/provider-success");
  await expect(page.getByTestId("ops-provider-success")).toBeVisible({ timeout: 40_000 });
  await page.getByTestId("ps-evaluate").click();
  const orgs = page.getByTestId("ps-org");
  await expect(orgs.first()).toBeVisible();
  await expect(page.getByTestId("ps-orgs")).toContainText("Synthetic Nile Clinic");
  await expect(page.getByTestId("ps-orgs")).toContainText("No services or prices");
  await expect(page.getByTestId("ps-orgs")).toContainText("Listing paused");
  await expect(page.getByTestId("ps-nudges-state")).toContainText("Reminders are off");
  const nile = orgs.filter({ hasText: "Synthetic Nile Clinic" });
  await nile.getByRole("button", { name: "Record consent" }).click();
  await page.getByLabel(/How did the organisation agree/).fill("Owner agreed on the onboarding call (synthetic)");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(nile).toContainText("Consented");
  await orgs.filter({ hasText: "Synthetic Delta Pharmacy" }).getByRole("button", { name: "Opt out" }).click();
  await expect(orgs.filter({ hasText: "Synthetic Delta Pharmacy" })).toContainText("Opted out");
  await expect(page.getByTestId("ps-effect")).toContainText("Do reminders help?");
  expect(await axeSerious(page, "[data-testid='ops-provider-success']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "provider-success-en.png"), fullPage: true });
});

test("OB-36 in Arabic on a phone: right-to-left, no horizontal overflow, axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await open(browser, "/provider-success", { lang: "ar", width: 390 });
  await expect(page.getByTestId("ops-provider-success")).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId("ps-orgs")).toContainText("عيادة النيل");
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  await noOverflow(page, "provider success ar 390");
  expect(await axeSerious(page, "[data-testid='ops-provider-success']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "provider-success-ar-390.png"), fullPage: true });
});
