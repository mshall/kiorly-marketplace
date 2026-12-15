import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import pg from "pg";

/**
 * OB-14 applicant portal and OB-35 checklist in a real browser against the real Kiorly API on a private stack (e2e/apply/stack.mjs): fake Passport, a
 * throwaway database. A nurse applies (setup, pack questions with autosave and a past-expiry error, scanned uploads with a refused test-virus file,
 * declaration, send); Kiorly asks for a correction; the applicant replaces the document in Arabic on a phone (dark) and sends it back; a support person
 * helps with a code as themselves; a new applicant sees the deterministic checklist. EN and AR, desktop and phone, axe (serious and critical).
 * Run: CARE_PG=postgresql://postgres:postgres@127.0.0.1:<private port> node e2e/apply/stack.mjs up && npx playwright test -c e2e/apply/playwright.config.ts
 * SYNTHETIC people and files only; the fake Passport's /test-token exists only in this stack.
 */
const PASSPORT = process.env.KX_APPLY_PASSPORT ?? "http://localhost:4795";
const API = process.env.KX_APPLY_API ?? "http://localhost:4796";
const SHOTS = process.env.SHOTS_DIR ?? path.resolve(process.cwd(), "e2e/apply/.state/shots"); mkdirSync(SHOTS, { recursive: true });
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].filter(Boolean).find((p) => existsSync(p!));
const CONSENT = JSON.stringify({ v: 1, textVersion: "TODO_NEEDS_HUMAN_v0", analytics: false, marketing: false, consentId: null, at: "2026-11-24T00:00:00.000Z" });
const PDF = (extra = "") => ({ name: "document.pdf", mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n${extra}\n%%EOF`) });
const PNG = { name: "id-clear.png", mimeType: "image/png", buffer: Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 1)]) };
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

async function signIn(page: Page, user: "patient" | "second" | "support", to: string, prefs: { lang?: "en" | "ar"; theme?: "light" | "dark" } = {}) {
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
const newPage = async (browser: Browser, viewport = { width: 1280, height: 900 }, locale = "en-GB") => (await browser.newContext({ viewport, locale, timezoneId: "Africa/Cairo" })).newPage();
const token = async (user: "ops") => (await (await fetch(`${PASSPORT}/test-token?user=${user}`)).json()).access_token as string;
const api = async (method: string, p: string, body?: object) => { const r = await fetch(`${API}/api/v1${p}`, { method, headers: { authorization: `Bearer ${await token("ops")}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };

test.describe.configure({ mode: "serial" });
// each run starts from no applications (throwaway database of this stack only; never 5433)
test.beforeAll(async () => {
  const url = process.env.KX_APPLY_DB ?? "postgresql://postgres:postgres@127.0.0.1:55731/kx_apply_e2e";
  if (/:5433\//.test(url)) throw new Error("refusing the shared Postgres");
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { for (const t of ["OnboardingConsultantProposal", "OnboardingConsultantTurn", "ProviderApplicantAssist", "ProviderApplicantDocument", "ProviderApplicantDraft", "ProviderApplicationRequest", "ProviderApplication"]) await c.query(`DELETE FROM "${t}"`); } finally { await c.end(); }
});

test("EN desktop: a nurse applies; only the pack's questions; autosave with a clear past-date error; a test-virus file is refused; declaration; sent; axe at every step", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser);
  await page.addInitScript(([c]) => { try { localStorage.setItem("kx-consent", c!); } catch { /* */ } }, [CONSENT]);
  await page.goto("/en/apply");
  await expect(page.getByTestId("apply-landing")).toBeVisible();
  expect(await axeSerious(page, "[data-testid='apply-page']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "landing-en.png"), fullPage: true });
  await signIn(page, "patient", "/apply");
  await page.getByTestId("apply-begin").click();
  await page.getByTestId("type-PROFESSIONAL").click();
  await page.getByTestId("mode-B").click();
  await page.getByTestId("vertical-NURSE").click();
  expect(await axeSerious(page, "[data-testid='setup']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "setup-en.png"), fullPage: true });
  await page.getByTestId("setup-continue").click();
  await expect(page.getByTestId("questions-ORGANISATION")).toBeVisible();
  await expect(page.getByTestId("q-cr_number")).toHaveCount(0); // an independent nurse is not asked company questions
  await page.getByTestId("q-practice_name_ar").fill("منى عادل");
  await page.getByTestId("q-governorate").selectOption("CAIRO");
  await page.getByTestId("q-city").fill("Maadi");
  await expect(page.getByTestId("save-state")).toHaveText("All changes saved", { timeout: 10_000 });
  expect(await axeSerious(page, "[data-testid='questions-ORGANISATION']")).toEqual([]);
  await page.getByTestId("next").click();
  await page.getByTestId("q-professional_licence_number").fill("N-12345");
  await page.getByTestId("q-syndicate_number").fill("778899");
  await page.getByTestId("q-professional_licence_expiry").fill("2020-01-01");
  await page.getByTestId("q-professional_licence_expiry").blur();
  await expect(page.getByText("This date has passed. A licence must still be valid.")).toBeVisible({ timeout: 10_000 });
  await page.getByTestId("q-professional_licence_expiry").fill("2031-05-01");
  await page.getByTestId("q-professional_licence_expiry").blur();
  await expect(page.getByTestId("save-state")).toHaveText("All changes saved", { timeout: 10_000 });
  await page.screenshot({ path: path.join(SHOTS, "credentials-en.png"), fullPage: true });
  await page.getByTestId("next").click();
  await expect(page.getByTestId("documents")).toBeVisible();
  await page.getByTestId("doc-national_id-input").setInputFiles({ ...PDF(EICAR), name: "virus.pdf" });
  await expect(page.getByTestId("doc-national_id-error")).toContainText("rejected by the security scan");
  for (const k of ["national_id", "bank_proof", "professional_licence", "syndicate_card"]) {
    await page.getByTestId(`doc-${k}-input`).setInputFiles(PDF());
    await expect(page.getByTestId(`doc-${k}-state`)).toHaveText("Uploaded", { timeout: 15_000 });
  }
  expect(await axeSerious(page, "[data-testid='documents']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "documents-en.png"), fullPage: true });
  await page.getByTestId("next").click();
  await expect(page.getByTestId("submit")).toBeDisabled();
  await page.getByTestId("declaration").click();
  expect(await axeSerious(page, "[data-testid='review']")).toEqual([]);
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("app-status")).toHaveText("Sent");
  await expect(page.getByTestId("fixture-note")).toBeVisible(); // test environment: nothing can approve a real provider
  expect(await axeSerious(page, "[data-testid='status']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "status-sent-en.png"), fullPage: true });
});

test("AR phone (dark): Kiorly asks for a correction with a reason; the applicant replaces the ID and sends it back; RTL, no overflow, axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const list = await api("GET", "/provider-applications?status=SUBMITTED");
  const app = list.body.find((a: { orgRef: string }) => a.orgRef.startsWith("kxo_"));
  expect(app, JSON.stringify(list.body).slice(0, 300)).toBeTruthy();
  expect((await api("POST", `/provider-applications/${app.applicationId}/transitions`, { to: "AWAITING_DOCUMENTS" })).status).toBe(200);
  expect((await api("POST", `/provider-applications/${app.applicationId}/tasks/national_id/decision`, { decision: "REJECTED" })).status).toBe(200);
  expect((await api("POST", `/provider-applications/${app.applicationId}/transitions`, { to: "AWAITING_PROVIDER_ACTION", reason: "صورة البطاقة غير واضحة، ارفع نسخة واضحة للوجهين" })).status).toBe(200);
  const page = await newPage(browser, { width: 390, height: 844 }, "ar-EG");
  await signIn(page, "patient", "/apply", { lang: "ar", theme: "dark" });
  await expect(page.getByTestId("needs-changes")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  await expect(page.getByTestId("correction-reason")).toHaveText("صورة البطاقة غير واضحة، ارفع نسخة واضحة للوجهين");
  await expect(page.getByTestId("resubmit")).toBeDisabled();
  await noOverflow(page, "AR phone correction");
  expect(await axeSerious(page, "[data-testid='status']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "correction-ar-phone-dark.png"), fullPage: true });
  await page.getByTestId("doc-national_id-input").setInputFiles(PNG);
  await expect(page.getByTestId("resubmit")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("resubmit").click();
  await expect(page.getByTestId("app-status")).toHaveText("المستندات قيد الفحص");
  await page.screenshot({ path: path.join(SHOTS, "resubmitted-ar-phone-dark.png"), fullPage: true });
});

test("assisted onboarding: the applicant shares a code, a Kiorly support person opens the application as themselves (banner, no send or withdraw); axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const applicant = await newPage(browser);
  await signIn(applicant, "patient", "/apply");
  await applicant.getByTestId("assist-get").click();
  const code = (await applicant.getByTestId("assist-code").textContent())!.trim();
  expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  await applicant.screenshot({ path: path.join(SHOTS, "assist-code-en.png"), fullPage: true });
  const support = await newPage(browser);
  await signIn(support, "support", "/apply/assist");
  await support.getByTestId("assist-code-input").fill(code);
  expect(await axeSerious(support, "[data-testid='assist-page']")).toEqual([]);
  await support.getByTestId("assist-redeem").click();
  await expect(support.getByTestId("assist-banner").first()).toBeVisible();
  await expect(support.getByTestId("withdraw")).toHaveCount(0);
  await expect(support.getByTestId("assist-get")).toHaveCount(0);
  expect(await axeSerious(support, "[data-testid='assist-page']")).toEqual([]);
  await support.screenshot({ path: path.join(SHOTS, "assist-staff-en.png"), fullPage: true });
});

test("OB-35 flag OFF: a new applicant gets the deterministic checklist that leads to the next step; phone, no overflow, axe", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await newPage(browser, { width: 390, height: 844 });
  await signIn(page, "second", "/apply");
  await page.getByTestId("apply-begin").click();
  await page.getByTestId("type-ORGANISATION").click();
  await page.getByTestId("mode-C").click();
  await page.getByTestId("org-type").selectOption("SINGLE_BRANCH");
  await page.getByTestId("vertical-PHARMACY").click();
  await page.getByTestId("setup-continue").click();
  await expect(page.getByTestId("checklist")).toBeVisible();
  await expect(page.getByTestId("checklist")).toContainText("Answer: Legal name in Arabic");
  await expect(page.getByTestId("checklist")).toContainText("Upload: Pharmacy licence");
  await noOverflow(page, "phone checklist");
  expect(await axeSerious(page, "[data-testid='consultant']")).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "checklist-en-phone.png"), fullPage: true });
});
