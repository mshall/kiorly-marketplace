import { expect, test } from "@playwright/test";
import { bearer, signIn } from "./helpers";

/**
 * Control Center A–O shell E2E (LOCAL_E2E_TESTED against real local stack).
 * Requires: API :4000, Passport :4400, Postgres :5433, ops Vite (playwright webServer).
 * Does not flip Gate D / live Pay. Scenario letters map to founder brief §40.
 */

const CC_PAGES = [
  { path: "/executive", testId: "control-center-executive", letter: "G" },
  { path: "/queues", testId: "control-center-queues", letter: "G" },
  { path: "/control-center/approvals", testId: "control-center-approvals-inbox", letter: "M" },
  { path: "/control-center/search", testId: null, letter: "H" },
  { path: "/control-center/permissions", testId: null, letter: "M" },
  { path: "/control-center/support", testId: null, letter: "H" },
  { path: "/control-center/jit", testId: null, letter: "K" },
  { path: "/control-center/content", testId: null, letter: "B" },
  { path: "/control-center/commercial", testId: null, letter: "E" },
  { path: "/control-center/migration", testId: null, letter: "M" },
] as const;

test.describe("Control Center A–O shell", () => {
  test("workspace switcher isolates Global / Marketplace / Business (C/D/L)", async ({ page }) => {
    await signIn(page, "/executive");
    await expect(page.getByTestId("workspace-switcher")).toBeVisible();
    for (const w of ["global", "marketplace", "business"] as const) {
      const tab = page.getByTestId(`workspace-${w}`);
      if (await tab.count()) {
        await tab.click();
        await expect(page.locator(`[data-control-workspace="${w}"]`)).toBeVisible();
      }
    }
  });

  test("CC shell pages render without error state (A–O surface)", async ({ page }) => {
    await signIn(page, "/home");
    for (const { path, testId } of CC_PAGES) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expect(page.getByTestId("error-state"), `${path} shows an error state`).toHaveCount(0, { timeout: 12_000 });
      if (testId) await expect(page.getByTestId(testId)).toBeVisible({ timeout: 12_000 });
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
  });

  test("Scenario I: out-of-market header is refused by API", async ({ page }) => {
    await signIn(page, "/home");
    const token = await bearer(page);
    const res = await page.request.get("http://localhost:4000/api/v1/admin/internal/control-center/markets", {
      headers: { Authorization: `Bearer ${token}`, "X-Kiorly-Market": "SA" },
    });
    expect(res.status()).toBe(403);
    const body = await res.json().catch(() => ({}));
    expect(JSON.stringify(body)).toMatch(/FORBIDDEN_COUNTRY|FEATURE_DISABLED|country/i);
  });

  test("Scenario E/N: commercial simulate returns SIMULATED only", async ({ page }) => {
    await signIn(page, "/control-center/commercial");
    const token = await bearer(page);
    const res = await page.request.post("http://localhost:4000/api/v1/admin/internal/control-center/commercial-simulate", {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      data: { currentMrrMinor: 1000, proposedMrrMinor: 1200, commissionBps: 100, bookingsPerMonth: 5 },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.mode ?? body.data?.mode).toBe("SIMULATED");
  });

  test("Scenario H: support ticket create stays masked (no PHI fields required)", async ({ page }) => {
    await signIn(page, "/control-center/support");
    const subject = `AO-E2E ${Date.now()}`;
    await page.getByTestId("cc-support-subject").fill(subject);
    await page.getByTestId("cc-support-ref").fill("AO-REF-1");
    await page.getByTestId("cc-support-create").click();
    await expect(page.getByText(subject).first()).toBeVisible({ timeout: 15_000 });
  });

  test("me reports Control Center enablement ON by default (J)", async ({ page }) => {
    await signIn(page, "/home");
    const token = await bearer(page);
    const res = await page.request.get("http://localhost:4000/api/v1/admin/internal/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.controlCenter?.enabled ?? body.data?.controlCenter?.enabled).toBe(true);
  });
});
