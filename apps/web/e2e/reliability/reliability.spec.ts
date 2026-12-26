import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { signKiorlyRequest } from "@kiorly/contracts";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Patient reliability record (founder 4 Dec 2026: providers never rate patients publicly) in a real browser against the real Kiorly API on a private stack:
 * the patient's own record (EN desktop, AR phone light and dark), disputing an entry (excluded at once), showing the valued-patient badge by choice; the ops console
 * resolving the dispute with a reason and previewing what a provider sees; the signed provider read for an active booking; no exposure on public pages. axe (serious
 * and critical), keyboard, no horizontal overflow at 375 px. SYNTHETIC data.
 * Run: REL_PG=postgresql://postgres:postgres@127.0.0.1:<private port> node e2e/reliability/stack.mjs up && npx playwright test -c e2e/reliability/playwright.config.ts
 */
const PASSPORT = process.env.KX_REL_PASSPORT ?? "http://localhost:4751";
const API = process.env.KX_REL_API ?? "http://localhost:4752";
const OPS = process.env.KX_REL_OPS ?? "http://localhost:5195";
const SHOTS = process.env.SHOTS_DIR ?? path.resolve(process.cwd(), "e2e/reliability/.state/shots"); mkdirSync(SHOTS, { recursive: true });
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].filter(Boolean).find((p) => existsSync(p!));
const CONSENT = JSON.stringify({ v: 1, textVersion: "TODO_NEEDS_HUMAN_v0", analytics: false, marketing: false, consentId: null, at: "2026-11-24T00:00:00.000Z" });

async function signIn(page: Page, to: string, prefs: { lang?: "en" | "ar"; theme?: "light" | "dark" } = {}) {
  await page.addInitScript(([c, l, t]) => { try { localStorage.setItem("kx-consent", c!); if (l) localStorage.setItem("kx-lang", l); if (t) localStorage.setItem("kx-theme", t); } catch { /* storage unavailable */ } }, [CONSENT, prefs.lang ?? "", prefs.theme ?? ""]);
  await (await fetch(`${PASSPORT}/switch?user=patient`)).json();
  await page.goto(`/${prefs.lang ?? "en"}/signin?returnTo=${encodeURIComponent(to)}`);
  await page.getByTestId("entry-continue").click();
  const origin = new URL(page.url()).origin;
  await page.waitForURL((u) => u.origin === origin && !u.pathname.includes("/signin") && !u.pathname.includes("/auth/callback"), { timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  if (page.url().includes("/welcome")) await page.getByTestId("welcome-skip-all").click();
  await page.goto(`/${prefs.lang ?? "en"}${to}`);
}
async function axeSerious(page: Page, selector: string) {
  await page.emulateMedia({ reducedMotion: "reduce" }); await page.waitForTimeout(600);
  await page.addScriptTag({ path: AXE! });
  return page.evaluate(async (sel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (window as any).axe.run(document.querySelector(sel), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return r.violations.filter((v: any) => v.impact === "serious" || v.impact === "critical").map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`);
  }, selector);
}
const noOverflow = async (page: Page, where: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where} overflows horizontally`).toBeLessThanOrEqual(1);
const newPage = async (browser: Browser, viewport = { width: 1280, height: 900 }, colorScheme: "light" | "dark" = "light") => (await browser.newContext({ viewport, locale: "en-GB", timezoneId: "Africa/Cairo", colorScheme })).newPage();
const signedIndicator = async (bookingRef: string, org = "mock-nurse-1") => {
  const p = "/api/v1/vertical/reliability/indicator"; const raw = JSON.stringify({ bookingRef });
  const s = signKiorlyRequest({ clientKey: "kx_dev_client", clientSecret: "kx_dev_webhook_secret", method: "POST", path: p, body: raw });
  return fetch(`${API}${p}`, { method: "POST", headers: { ...s.headers, "X-Kiorly-Org-Ref": org, "content-type": "application/json" }, body: raw });
};

test.describe.configure({ mode: "serial" });
// W602 / review W610: stack.mjs no longer seeds booking rows (the Provider owns the booking table; the Marketplace copy is quarantined by P5a and dropped by P5b), so the data this serial journey
// asserts (bk_rel_active, the six record entries, "Demo Dental Clinic", the dispute) is not there. Skipped explicitly rather than left silently broken; no CI job runs it. Re-enable once the
// stack seeds those bookings through the Provider owner contract (a Provider peer with its own table) instead of this database.
test.skip(true, "reliability journey needs booking rows owned by the Provider; the stack no longer seeds the Marketplace copy");

test("provider read: signed, organisation-scoped, only for an active booking, facts only", async () => {
  const r = await signedIndicator("bk_rel_active");
  expect(r.status).toBe(200);
  const b = await r.json();
  expect(b).toMatchObject({ indicator: "NOTE", label: { en: "1 no-show in the last 5 bookings" }, facts: { noShows: 1, attended: 4 } });
  expect(JSON.stringify(b)).not.toMatch(/Dental|Physio|sub_rel|Amira/);
  expect((await signedIndicator("bk_rel_active", "mock-physio-9")).status).toBe(404); // another organisation learns nothing
  expect((await fetch(`${API}/api/v1/vertical/reliability/indicator`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bookingRef: "bk_rel_active" }) })).status).toBe(401); // unsigned
});

test("patient (EN, desktop): sees the record and what a provider sees, disputes the no-show (excluded at once), keyboard and axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser);
  await signIn(page, "/account");
  await page.getByTestId("link-reliability").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("My booking record");
  await expect(page.getByTestId("rel-indicator")).toContainText("1 no-show in the last 5 bookings");
  await expect(page.getByTestId("rel-entry")).toHaveCount(6);
  await expect(page.getByTestId("rel-entry").filter({ hasText: "Demo Dental Clinic" }).first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, "patient-record-en-desktop.png"), fullPage: true });
  expect(await axeSerious(page, "[data-testid='reliability-page']")).toEqual([]);
  // dispute by keyboard
  const open = page.getByTestId("rel-dispute-open");
  await expect(open).toHaveCount(1);
  await open.focus(); await page.keyboard.press("Enter");
  await expect(page.getByTestId("rel-dispute-dialog")).toBeVisible();
  expect(await axeSerious(page, "[data-testid='rel-dispute-dialog']")).toEqual([]);
  await page.getByTestId("rel-reason-DID_ATTEND").click();
  await page.getByTestId("rel-dispute-note").fill("I was there at 10:00 and waited");
  await page.screenshot({ path: path.join(SHOTS, "patient-dispute-dialog-en.png") });
  await page.getByTestId("rel-dispute-send").click();
  await expect(page.getByTestId("rel-dispute-dialog")).toBeHidden();
  await expect(page.getByTestId("rel-dispute-state")).toHaveText("Dispute under review");
  await expect(page.getByTestId("rel-indicator")).toHaveAttribute("data-indicator", "RELIABLE");
  // the badge needs 5 attended visits: not earned yet, so no switch
  await expect(page.getByTestId("rel-badge")).toContainText("Earn it with");
  await expect(page.getByTestId("rel-badge-switch")).toHaveCount(0);
  await page.screenshot({ path: path.join(SHOTS, "patient-record-after-dispute-en.png"), fullPage: true });
});

for (const theme of ["light", "dark"] as const) {
  test(`patient (AR, 375 px, ${theme}): right-to-left, no overflow, axe`, async ({ browser }) => {
    if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
    const page = await newPage(browser, { width: 375, height: 812 }, theme);
    await signIn(page, "/account/reliability", { lang: "ar", theme });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("سجل حجوزاتي");
    expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
    await expect(page.getByTestId("rel-entries")).toContainText("عدم حضور");
    await noOverflow(page, `reliability ar 375 ${theme}`);
    expect(await axeSerious(page, "[data-testid='reliability-page']")).toEqual([]);
    await page.screenshot({ path: path.join(SHOTS, `patient-record-ar-375-${theme}.png`), fullPage: true });
  });
}

test("ops: resolve the dispute with a reason (audited), see the conduct queue, preview what a provider sees", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser);
  await (await fetch(`${PASSPORT}/switch?user=ops`)).json();
  await page.addInitScript(() => { try { localStorage.setItem("kx-ops-lang", "en"); localStorage.setItem("i18nextLng", "en"); } catch { /* none */ } });
  await page.goto(`${OPS}/reliability`);
  await expect(page.getByTestId("ops-reliability")).toBeVisible({ timeout: 40_000 });
  await expect(page.getByText("Says they attended")).toBeVisible();
  expect(await axeSerious(page, "[data-testid='ops-reliability']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "ops-disputes.png"), fullPage: true });
  await page.getByRole("button", { name: /Uphold/ }).click();
  await page.getByTestId("rel-reason").fill("Provider's check-in log shows the patient arrived");
  await page.getByTestId("rel-confirm").click();
  await expect(page.getByTestId("rel-reason-dialog")).toBeHidden();
  await page.getByTestId("rel-tab-conduct").click();
  await expect(page.getByText("Verbal abuse")).toBeVisible();
  await page.getByTestId("rel-tab-settings").click();
  await expect(page.getByTestId("provider-indicator-card")).toHaveCount(3);
  await page.getByLabel(/Preview a patient/).fill("sub_rel_patient");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByTestId("provider-indicator-card")).toHaveCount(4);
  await expect(page.getByTestId("provider-indicator-card").nth(3)).toHaveAttribute("data-indicator", "RELIABLE");
  expect(await axeSerious(page, "[data-testid='ops-reliability']")).toEqual([]);
  await page.getByTestId("rel-provider-preview").screenshot({ path: path.join(SHOTS, "provider-indicator-preview.png") });
  await page.screenshot({ path: path.join(SHOTS, "ops-rules-and-wording.png"), fullPage: true });
  await page.getByTestId("rel-tab-audit").click();
  await expect(page.getByText("reliability.dispute_resolve").first()).toBeVisible();
  await expect(page.getByText("reliability.view").first()).toBeVisible();
});

test("patient: the upheld dispute shows the reason; no public page carries any of it", async ({ browser }) => {
  const page = await newPage(browser);
  await signIn(page, "/account/reliability");
  await expect(page.getByTestId("rel-dispute-state")).toHaveText("Dispute accepted");
  await expect(page.getByTestId("rel-entry").filter({ hasText: "Provider's check-in log" })).toHaveCount(1);
  for (const p of ["/api/v1/search?specialty=dermatology", "/api/v1/providers/x/reviews", "/api/v1/bootstrap"]) {
    const body = await (await fetch(`${API}${p}`)).text();
    expect([p, /reliab|no-show|NO_SHOW|kx_rf_|valued/i.test(body)]).toEqual([p, false]);
  }
});
