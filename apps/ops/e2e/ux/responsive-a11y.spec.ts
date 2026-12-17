import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { gotoSettled, mockApi, pageFacts, signInFixture } from "./harness";

/** Regression gate for Workstream E. FIXTURE_TESTED (page.route fixtures, no live API). */
const ROUTES = ["/home", "/executive", "/queues", "/flags", "/fees", "/commissions", "/leads", "/providers", "/growth", "/control-center/support", "/reviews", "/availability", "/seo", "/kiorly-plans", "/control-center/customer-success", "/control-center/jit", "/control-center/renewals", "/comms", "/reliability"];
const WIDTHS = [1920, 1440, 1024, 768, 430, 390];

test.describe("no horizontal page overflow at every supported width, English and Arabic", () => {
  for (const lang of ["en", "ar"]) {
    test(`overflow ${lang}`, async ({ page }) => {
      test.setTimeout(ROUTES.length * (WIDTHS.length * 1_500 + 25_000) + 60_000);
      await signInFixture(page, ["super_admin"], { lang });
      const ctl = await mockApi(page, "empty");
      const bad: string[] = [];
      for (const route of ROUTES) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoSettled(page, ctl, route);
        for (const w of WIDTHS) {
          await page.setViewportSize({ width: w, height: 900 });
          await page.waitForTimeout(150);
          const f = await pageFacts(page);
          if (f.overflowX > 0) bad.push(`${lang} ${route} @${w}: +${f.overflowX}px ${f.wide.join(" | ")}`);
        }
      }
      expect(bad).toEqual([]);
    });
  }
});

test("forms: every control has an accessible name and no icon-only control is unnamed", async ({ page }) => {
  test.setTimeout(ROUTES.length * 25_000 + 60_000);
  await signInFixture(page);
  const ctl = await mockApi(page, "empty");
  const bad: string[] = [];
  for (const route of ROUTES) {
    await gotoSettled(page, ctl, route);
    const f = await pageFacts(page);
    for (const x of [...f.unnamedButtons, ...f.unlabelled]) bad.push(`${route}: ${x}`);
  }
  expect(bad).toEqual([]);
});

test("axe WCAG 2.2 AA: no critical or serious violation on the representative pages (light and dark)", async ({ page }) => {
  test.setTimeout(ROUTES.length * 2 * 30_000 + 60_000);
  const bad: string[] = [];
  for (const theme of ["light", "dark"] as const) {
    await signInFixture(page, ["super_admin"], { theme });
    const ctl = await mockApi(page, "empty");
    for (const route of ROUTES) {
      await gotoSettled(page, ctl, route);
      const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      // The OpsLayout environment chip (amber on amber, F-owned) is tracked as E-REQ-03 in Docs/recovery/requests/E.md; every other node must be clean.
      for (const v of r.violations) v.nodes = v.nodes.filter((n) => !(v.id === "color-contrast" && /bg-amber-500\/15 px-2 py-1 text-\[11px\]/.test(n.html)));
      for (const v of r.violations) if (v.nodes.length && (v.impact === "serious" || v.impact === "critical")) bad.push(`${theme} ${route}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target?.join(" ")}`);
    }
    await page.unroute(/\/api\/|\/v1\//);
    await page.evaluate(() => localStorage.removeItem("kx-theme"));
  }
  expect(bad).toEqual([]);
});

test("keyboard: the first Tab stop is the skip link and it moves focus to main content", async ({ page }) => {
  await signInFixture(page);
  const ctl = await mockApi(page, "empty");
  await gotoSettled(page, ctl, "/flags");
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("href") ?? "");
  expect(first).toBe("#main-content");
  await page.keyboard.press("Enter");
  // the app router may handle the anchor, so accept either the URL fragment or focus landing on <main>
  const landed = await page.evaluate(() => location.hash === "#main-content" || document.activeElement?.id === "main-content");
  expect(landed).toBe(true);
});

test("a failing request shows a specific, retryable error and never an endless spinner", async ({ page }) => {
  await signInFixture(page);
  await mockApi(page, "error");
  await page.goto("/fees");
  await expect(page.getByTestId("error-state")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("error-state")).toContainText(/server could not complete/i);
  await expect(page.getByRole("button", { name: /try again/i })).toBeVisible();
  expect(await page.locator(".animate-pulseline").count()).toBe(0);
});
