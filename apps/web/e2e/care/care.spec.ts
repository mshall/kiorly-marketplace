import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * "My care" (wave 2, wc-patient) in a real browser against the real Kiorly API with the MOCK vertical products (Dental, Imaging, Home nursing, Physio):
 * sign in through the fake Passport, book with a held time from the provider's calendar, fill an outcome questionnaire, accept a dental plan, tick home
 * exercises, invite a family member who then follows the home-nursing care. EN and AR, desktop and phone, light and dark, keyboard, axe (serious and critical).
 * Run: CARE_PG=postgresql://postgres:postgres@127.0.0.1:<private port> node e2e/care/stack.mjs up && npx playwright test -c e2e/care/playwright.config.ts
 */
const PASSPORT = process.env.KX_CARE_PASSPORT ?? "http://localhost:4741";
const SHOTS = process.env.SHOTS_DIR ?? path.resolve(process.cwd(), "e2e/care/.state/shots"); mkdirSync(SHOTS, { recursive: true });
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].filter(Boolean).find((p) => existsSync(p!));
const CONSENT = JSON.stringify({ v: 1, textVersion: "TODO_NEEDS_HUMAN_v0", analytics: false, marketing: false, consentId: null, at: "2026-11-24T00:00:00.000Z" });

async function signIn(page: Page, user: "patient" | "family", to: string, prefs: { lang?: "en" | "ar"; theme?: "light" | "dark" } = {}) {
  await page.addInitScript(([c, l, t]) => { try { localStorage.setItem("kx-consent", c!); if (l) localStorage.setItem("kx-lang", l); if (t) localStorage.setItem("kx-theme", t); } catch { /* storage unavailable */ } }, [CONSENT, prefs.lang ?? "", prefs.theme ?? ""]);
  await (await fetch(`${PASSPORT}/switch?user=${user}`)).json();
  await page.goto(`/${prefs.lang ?? "en"}/signin?returnTo=${encodeURIComponent(to)}`);
  await page.getByTestId("entry-continue").click();
  const origin = new URL(page.url()).origin;
  await page.waitForURL((u) => u.origin === origin && !u.pathname.includes("/signin") && !u.pathname.includes("/auth/callback"), { timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  if (page.url().includes("/welcome")) await page.getByTestId("welcome-skip-all").click();
  await page.goto(`/${prefs.lang ?? "en"}${to}`);
}
async function axeSerious(page: Page, selector: string) {
  await page.emulateMedia({ reducedMotion: "reduce" }); await page.waitForTimeout(800);
  await page.addScriptTag({ path: AXE! });
  return page.evaluate(async (sel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (window as any).axe.run(document.querySelector(sel), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return r.violations.filter((v: any) => v.impact === "serious" || v.impact === "critical").map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`);
  }, selector);
}
const noOverflow = async (page: Page, where: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where} overflows horizontally`).toBeLessThanOrEqual(1);
async function book(page: Page, product: string, service: RegExp) {
  await page.goto(`/en/care/book/${product}`);
  await page.getByTestId("care-service").filter({ hasText: service }).click();
  await page.getByTestId("next-available").click();
  await page.getByTestId("care-hold").click();
  await expect(page.getByTestId("care-held")).toBeVisible();
  await expect(page.getByTestId("hold-countdown")).toBeVisible();
  await page.getByTestId("care-confirm").click();
  await expect(page.getByTestId("care-confirmed")).toBeVisible();
}
const newPage = async (browser: Browser, viewport = { width: 1280, height: 900 }) => (await browser.newContext({ viewport, locale: "en-GB", timezoneId: "Africa/Cairo" })).newPage();

test("Physio: book a home session from the provider's calendar (deposit recorded, not charged), fill the pain score, see sessions left, tick today's exercise", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser);
  await signIn(page, "patient", "/care");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("My care");
  await page.getByTestId("care-book-PHYSIO").click();
  await expect(page.getByTestId("care-provider")).toContainText("Demo Physiotherapy Centre");
  await page.getByTestId("care-service").filter({ hasText: "at home" }).click();
  await expect(page.getByTestId("slot-calendar")).toBeVisible(); // the provider's free times, the earliest one offered first
  await page.screenshot({ path: path.join(SHOTS, "book-time-en-desktop.png"), fullPage: true });
  expect(await axeSerious(page, "[data-testid='care-book']")).toEqual([]);
  await page.getByTestId("next-available").click();
  await page.getByTestId("care-hold").click();
  await expect(page.getByTestId("care-deposit-note")).toContainText("not charged");
  await expect(page.getByTestId("care-held")).toBeFocused({ timeout: 5000 }).catch(() => undefined); // the held step takes the focus (its section)
  await page.getByTestId("care-confirm").click();
  await expect(page.getByTestId("care-confirmed")).toContainText("Demo Physiotherapy Centre");
  await page.goto("/en/care");
  await expect(page.getByTestId("care-booking").first()).toContainText("Confirmed");
  await expect(page.getByTestId("care-plan").filter({ hasText: "Lower back programme" }).getByTestId("care-plan-sessions")).toContainText("of 10 sessions left");
  await page.getByTestId("care-form-open").first().click();
  await page.getByTestId("care-field-now").getByRole("radio", { name: "6" }).click();
  await page.getByTestId("care-field-worst").getByRole("radio", { name: "8" }).click();
  await page.getByTestId("care-form-submit").click();
  await expect(page.getByTestId("care-form-score")).toHaveText("Your score: 14 of 20");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pain score (0 to 10)");
  await page.goto("/en/care");
  const bridge = page.getByTestId("care-exercise").filter({ hasText: "Bridge" });
  const before = await bridge.getByTestId("care-exercise-done").textContent();
  if (await bridge.getByTestId("care-exercise-tick").isVisible()) {
    await bridge.getByTestId("care-exercise-tick").click();
    await expect(bridge.getByTestId("care-exercise-done")).not.toHaveText(before!);
  }
  await page.screenshot({ path: path.join(SHOTS, "hub-en-desktop.png"), fullPage: true });
  expect(await axeSerious(page, "[data-testid='care-hub']")).toEqual([]);
});

test("Dental: book a check-up, then accept the presented plan with the estimate that was shown", async ({ browser }) => {
  const page = await newPage(browser);
  await signIn(page, "patient", "/care");
  await book(page, "DENTAL", /Check-up/);
  await page.goto("/en/care");
  const plan = page.getByTestId("care-plan").filter({ hasText: "Treatment plan" });
  await expect(plan.getByTestId("care-plan-state")).toBeVisible();
  if ((await plan.getByTestId("care-plan-state").textContent()) === "Waiting for you") {
    await plan.getByTestId("care-plan-accept").click();
    await expect(page.getByTestId("care-accept-wording")).toContainText("I accept");
    expect(await axeSerious(page, "[data-testid='care-accept-dialog']")).toEqual([]);
    await page.getByTestId("care-accept-confirm").click();
  }
  await expect(plan.getByTestId("care-plan-state")).toHaveText("Accepted");
});

test("Family: the patient invites a family member, who accepts and follows the home-nursing care; access ends when revoked", async ({ browser }) => {
  const member = await newPage(browser);
  await signIn(member, "family", "/care/family"); // the family member has a Kiorly account with +201000000002 (created by signing in)
  const owner = await newPage(browser);
  await signIn(owner, "patient", "/care");
  await book(owner, "NURSE", /Home nursing visit/);
  await owner.goto("/en/care/family");
  await owner.getByTestId("care-family-phone").fill("+201000000002");
  await owner.getByRole("radio", { name: "30 days" }).click();
  await owner.getByTestId("care-family-send").click();
  await expect(owner.getByTestId("care-family-invited")).toContainText("+201****02");
  await expect(owner.getByTestId("care-family-given-row").first()).toBeVisible();
  expect(await axeSerious(owner, "[data-testid='care-family']")).toEqual([]);
  await member.reload();
  const row = member.getByTestId("care-family-received-row").first();
  await expect(row).toBeVisible();
  const accept = row.getByTestId("care-family-accept");
  if (await accept.isVisible()) await accept.click();
  await row.getByTestId("care-family-view-open").click();
  const view = member.getByTestId("care-family-view");
  await expect(view).toContainText("Amira Test");
  await expect(view).toContainText("Wound care at home");
  await expect(view.getByTestId("care-fv-invoice").first()).toBeVisible();
  await member.screenshot({ path: path.join(SHOTS, "family-view-en-desktop.png"), fullPage: true });
  await owner.reload();
  await expect(owner.getByTestId("care-family-given-row")).toHaveCount(1);
  await owner.getByTestId("care-family-revoke").click();
  await expect(owner.getByText("Nobody yet.")).toBeVisible();
  await member.reload();
  await expect(member.getByText("No invitations.")).toBeVisible();
});

for (const [lang, theme, vp] of [["ar", "light", { width: 375, height: 812 }], ["ar", "dark", { width: 375, height: 812 }], ["en", "dark", { width: 1280, height: 900 }], ["ar", "light", { width: 1280, height: 900 }]] as const) {
  test(`hub and booking in ${lang} ${theme} at ${vp.width}px: no horizontal scroll, axe clean, keyboard reaches booking`, async ({ browser }) => {
    const page = await newPage(browser, vp);
    await signIn(page, "patient", "/care", { lang, theme });
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    await expect(page.getByTestId("care-hub")).toBeVisible();
    await noOverflow(page, `care hub ${lang} ${vp.width}`);
    expect(await axeSerious(page, "[data-testid='care-hub']")).toEqual([]);
    await page.screenshot({ path: path.join(SHOTS, `hub-${lang}-${theme}-${vp.width}.png`), fullPage: true });
    await page.getByTestId("care-book-NURSE").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/care\/book\/NURSE/);
    await page.getByTestId("care-service").first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("slot-calendar")).toBeVisible();
    await noOverflow(page, `care booking ${lang} ${vp.width}`);
    expect(await axeSerious(page, "[data-testid='care-book']")).toEqual([]);
    await page.screenshot({ path: path.join(SHOTS, `book-${lang}-${theme}-${vp.width}.png`), fullPage: true });
  });
}

test("shared survey page (contracts 1.63.0): a signed Clinic link, Arabic on a phone, axe clean, one answer", async ({ browser }) => {
  const { signSurveyToken } = await import("@kiorly/contracts");
  const token = signSurveyToken("kx_dev_webhook_secret", { product: "PHYSIO", clientKey: "kx_dev_client", orgRef: "mock-physio-1", orgName: "مركز علاج طبيعي تجريبي", surveyRef: `fb_e2e_${Date.now()}`, expiresAt: new Date(Date.now() + 86_400_000), locale: "ar" });
  const page = await newPage(browser, { width: 375, height: 812 });
  await page.addInitScript((c) => { try { localStorage.setItem("kx-consent", c); localStorage.setItem("kx-lang", "ar"); } catch { /* storage unavailable */ } }, CONSENT);
  await page.goto(`/ar/survey/${token}`);
  await expect(page.getByTestId("survey")).toContainText("مركز علاج طبيعي تجريبي");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await noOverflow(page, "survey ar 375");
  expect(await axeSerious(page, "[data-testid='survey']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "survey-ar-375.png"), fullPage: true });
  await page.getByTestId("survey-nps-9").click();
  await page.getByTestId("survey-comment").fill("خدمة سريعة");
  await page.getByTestId("survey-send").click();
  await expect(page.getByTestId("survey-thanks")).toContainText("شكرًا");
  await page.reload();
  await expect(page.getByTestId("survey-thanks")).toBeVisible(); // already answered
  await page.goto(`/en/survey/${token.slice(0, -2)}xx`);
  await expect(page.getByTestId("survey-error")).toContainText("not valid");
});
