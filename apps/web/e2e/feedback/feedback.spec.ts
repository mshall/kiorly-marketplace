import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { signSurveyToken } from "@kiorly/contracts";

/**
 * Patient feedback engine (contracts 1.64.0) in a real browser against the real Kiorex API on a private stack (e2e/feedback/stack.mjs): a provider's signed review
 * invitation opens the one Kiorex review form without a login; offensive wording (EN, Egyptian Arabic, Arabizi) is caught while typing and held if sent; the
 * doctor profile shows the summary, distribution, aspects and verified reviews; the listing card shows stars or "New". EN and AR (RTL), desktop and phone, axe.
 * Run: CARE_PG=postgresql://postgres:postgres@127.0.0.1:<private port> node e2e/feedback/stack.mjs up && npx playwright test -c e2e/feedback/playwright.config.ts
 * SYNTHETIC listings and links only (signed with the dev Clinic webhook secret of the throwaway stack).
 */
const API = process.env.KX_FEEDBACK_API ?? "http://localhost:4792";
const SHOTS = process.env.SHOTS_DIR ?? path.resolve(process.cwd(), "e2e/feedback/.state/shots"); mkdirSync(SHOTS, { recursive: true });
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].filter(Boolean).find((p) => existsSync(p!));
const CONSENT = JSON.stringify({ v: 1, textVersion: "TODO_NEEDS_HUMAN_v0", analytics: false, marketing: false, consentId: null, at: "2026-11-24T00:00:00.000Z" });
const DOCTOR = "lst_e2e_sara";
let n = 0;
const token = (o: { product?: "CLINIC" | "PHYSIO" | "NURSE"; providerRef?: string; ref?: string } = {}) => signSurveyToken("kx_dev_webhook_secret", {
  product: o.product ?? "CLINIC", clientKey: "kx_dev_client", orgRef: "org_e2e_clinic", orgName: "Nile Clinic", surveyRef: o.ref ?? `e2e_${Date.now().toString(36)}_${n++}`,
  providerRef: o.providerRef ?? DOCTOR, expiresAt: new Date(Date.now() + 7 * 86_400_000), locale: "en",
});
const post = (t: string, body: object) => fetch(`${API}/api/v1/feedback/invite/${t}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

async function open(page: Page, url: string, prefs: { lang?: "en" | "ar"; theme?: "light" | "dark" } = {}) {
  await page.addInitScript(([c, l, t]) => { try { localStorage.setItem("kx-consent", c!); if (l) localStorage.setItem("kx-lang", l); if (t) localStorage.setItem("kx-theme", t); } catch { /* storage unavailable */ } }, [CONSENT, prefs.lang ?? "", prefs.theme ?? ""]);
  await page.goto(`/${prefs.lang ?? "en"}${url}`);
}
async function axeSerious(page: Page, selector: string) {
  await page.emulateMedia({ reducedMotion: "reduce" }); await page.waitForTimeout(600);
  await page.addScriptTag({ path: AXE! });
  return page.evaluate(async (sel) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (window as any).axe.run(document.querySelector(sel), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return r.violations.filter((v: any) => v.impact === "serious" || v.impact === "critical").map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((x: any) => x.target.join(" ")).join(" | ")}`);
  }, selector);
}
const noOverflow = async (page: Page, where: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where} overflows horizontally`).toBeLessThanOrEqual(1);
const newPage = async (browser: Browser, viewport = { width: 1280, height: 900 }, locale = "en-GB") => (await browser.newContext({ viewport, locale, timezoneId: "Africa/Cairo" })).newPage();

test.beforeAll(async () => {
  // a realistic profile: eight verified reviews from product invitations (stars, aspects, tags, comments in EN and AR); one offensive comment that must stay held
  const seed: [number, Record<string, number>, string[], string | undefined][] = [
    [5, { friendliness: 5, professionalism: 5, explanation: 5, waiting_time: 4, cleanliness: 5, value: 4 }, ["explained_clearly", "listened"], "Dr Sara listened carefully and explained every option. The clinic was spotless."],
    [5, { friendliness: 5, professionalism: 5, explanation: 5 }, ["on_time", "thorough"], "دكتورة محترمة جدا وشرحت كل حاجة بالتفصيل. الميعاد كان مظبوط."],
    [4, { friendliness: 4, professionalism: 5, waiting_time: 3, value: 4 }, ["thorough", "long_wait"], "Very thorough, but I waited about 25 minutes past my time."],
    [5, { friendliness: 5, professionalism: 5, cleanliness: 5 }, ["clean_clinic", "friendly_staff"], undefined],
    [4, { friendliness: 4, explanation: 4, value: 5 }, ["fair_price"], "Fair price and a clear plan. Reception could be friendlier."],
    [5, { friendliness: 5, professionalism: 5, explanation: 5, waiting_time: 5 }, ["on_time", "explained_clearly"], "El doctora kanet gamda gedan w el 3eyada nedeefa."],
    [3, { friendliness: 3, waiting_time: 2 }, ["long_wait"], "Good doctor, but the wait was long and nobody told us why."],
    [5, { friendliness: 5, professionalism: 5 }, ["listened"], "Call me on 01012345678 if you want details, very kind doctor."],
  ];
  // fixed survey references: a re-run (Playwright restarts the worker after a failure) edits the same reviews instead of adding more
  for (const [i, [overall, dimensions, tags, comment]] of seed.entries()) {
    const r = await post(token({ ref: `seed_${i}` }), { overall, dimensions, tags, ...(comment ? { comment } : {}), recommendNps: overall * 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const held = await post(token({ ref: "seed_held" }), { overall: 1, comment: "el doctor da 5awal" });
  expect(held.body.outcome).toBe("PENDING_MODERATION");
});

test("review invitation, EN desktop: overall first, the doctor's questions and tags; offensive wording is caught while typing (red) and the fair rewrite publishes (green); axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser);
  await open(page, `/review/${token()}`);
  await expect(page.getByTestId("feedback-form")).toBeVisible();
  await expect(page.getByTestId("feedback-type")).toHaveText("Doctor visit");
  await expect(page.getByTestId("fb-dim-friendliness")).toContainText("Friendliness of the doctor");
  await expect(page.getByTestId("fb-dim-professionalism")).toContainText("Professionalism of the doctor");
  await expect(page.getByTestId("fb-dim-recommend")).toHaveCount(0); // replaced by the 0-10 question on product links
  expect(await axeSerious(page, "[data-testid='feedback-form']")).toEqual([]);
  // keyboard: one tab stop, arrows pick the stars
  await page.getByTestId("fb-overall-1").focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight"); // nothing chosen: the first arrow picks 1
  await expect(page.getByTestId("fb-overall-5")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("fb-dim-friendliness-stars-5").click();
  await page.getByTestId("fb-dim-waiting_time-stars-4").click();
  await page.getByTestId("fb-tag-explained_clearly").click();
  // red: three samples the filter must hold (English obfuscated, Egyptian Arabic, Arabizi)
  for (const bad of ["what a f*cking joke", "الدكتور ده عرص", "el doctor da 5awal"]) {
    await page.getByTestId("fb-comment").fill(bad);
    await expect(page.getByTestId("fb-rephrase")).toBeVisible();
  }
  await page.screenshot({ path: path.join(SHOTS, "form-rephrase-en-desktop.png"), fullPage: true });
  // green: a fair, negative-but-honest comment publishes; a phone number is hidden
  await page.getByTestId("fb-comment").fill("Kind and clear, waited 10 minutes. Call 01098765432 for details.");
  await expect(page.getByTestId("fb-rephrase")).toHaveCount(0);
  await expect(page.getByTestId("fb-stripped")).toBeVisible();
  await page.getByTestId("fb-nps-9").click();
  await page.screenshot({ path: path.join(SHOTS, "form-en-desktop.png"), fullPage: true });
  await page.getByTestId("fb-submit").click();
  await expect(page.getByTestId("fb-thanks-outcome")).toHaveAttribute("data-outcome", "PUBLISHED");
  expect(await axeSerious(page, "[data-testid='rate-page']")).toEqual([]);
});

test("review invitation, AR phone (RTL) and dark: the form fits, reads right-to-left, passes axe; an offensive comment sent anyway waits for a check", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser, { width: 390, height: 844 }, "ar-EG");
  await open(page, `/review/${token({ product: "PHYSIO" })}`, { lang: "ar", theme: "dark" });
  await expect(page.getByTestId("feedback-form")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  await expect(page.getByTestId("feedback-type")).toHaveText("زيارة طبيب"); // providerRef names a doctor listing
  await noOverflow(page, "AR phone form");
  expect(await axeSerious(page, "[data-testid='feedback-form']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "form-ar-phone-dark.png"), fullPage: true });
  await page.getByTestId("fb-overall-2").click();
  await page.getByTestId("fb-comment").fill("يا ابن الكلب");
  await expect(page.getByTestId("fb-rephrase")).toContainText("إعادة صياغته");
  await page.getByTestId("fb-submit").click();
  await expect(page.getByTestId("fb-thanks-outcome")).toHaveAttribute("data-outcome", "PENDING_MODERATION");
});

test("doctor profile: summary, distribution, aspects, verified reviews (first name or 'Verified patient'), held comments never shown, personal data hidden; EN desktop and AR phone; axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser);
  await open(page, `/doctors/${DOCTOR}`);
  const box = page.getByTestId("provider-reviews");
  await expect(box.getByTestId("rating-summary")).toBeVisible();
  await expect(box.getByTestId("rating-count")).toContainText("verified ratings");
  await expect(box.getByTestId("rating-aspects")).toContainText("Friendliness of the doctor");
  await expect(box.getByTestId("public-review").first()).toBeVisible();
  await expect(box.getByTestId("verified-visit").first()).toHaveText("Verified visit");
  await expect(box).not.toContainText("5awal");
  await expect(box).not.toContainText("ابن الكلب");
  await expect(box).not.toContainText("01012345678");
  await box.scrollIntoViewIfNeeded();
  await box.screenshot({ path: path.join(SHOTS, "profile-reviews-en-desktop.png") });
  await page.screenshot({ path: path.join(SHOTS, "profile-en-desktop.png"), fullPage: true });
  expect(await axeSerious(page, "[data-testid='provider-reviews']")).toEqual([]);
  await page.getByTestId("filter-stars-3").click();
  await expect(box.getByTestId("public-review")).toHaveCount(1);
  await page.getByTestId("filter-stars-3").click();
  await page.getByTestId("reviews-sort").selectOption("lowest");
  await expect(box.getByTestId("public-review").first()).toContainText("wait was long");

  const ar = await newPage(browser, { width: 390, height: 844 }, "ar-EG");
  await open(ar, `/doctors/${DOCTOR}`, { lang: "ar" });
  const arBox = ar.getByTestId("provider-reviews");
  await expect(arBox.getByTestId("rating-aspects")).toContainText("لطف الطبيب");
  await noOverflow(ar, "AR phone profile");
  expect(await axeSerious(ar, "[data-testid='provider-reviews']")).toEqual([]);
  await arBox.screenshot({ path: path.join(SHOTS, "profile-reviews-ar-phone.png") });
});

test("listing cards: stars, average and count once there are enough reviews; 'New' under the small-sample threshold; axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  // one review for the second doctor: the card must say New, not 5.0
  expect((await post(token({ providerRef: "lst_e2e_omar", ref: "seed_omar" }), { overall: 5 })).status).toBe(200);
  const page = await newPage(browser);
  await open(page, "/search?specialty=dermatology");
  const sara = page.getByTestId("doctor-card").filter({ hasText: "Sara" });
  const omar = page.getByTestId("doctor-card").filter({ hasText: "Omar" });
  await expect(sara.getByTestId("rating-badge")).toBeVisible();
  await expect(omar.getByTestId("rating-badge-new")).toHaveText(/New/);
  await page.screenshot({ path: path.join(SHOTS, "listing-en-desktop.png"), fullPage: true });
  await sara.screenshot({ path: path.join(SHOTS, "listing-card-en.png") });
  expect(await axeSerious(page, "[data-testid='doctor-card']")).toEqual([]);
  const ar = await newPage(browser, { width: 390, height: 844 }, "ar-EG");
  await open(ar, "/search?specialty=dermatology", { lang: "ar" });
  await expect(ar.getByTestId("doctor-card").first()).toBeVisible();
  await noOverflow(ar, "AR phone listing");
  await ar.screenshot({ path: path.join(SHOTS, "listing-ar-phone.png"), fullPage: true });
});
