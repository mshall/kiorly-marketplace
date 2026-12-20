import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * V4.2 Resolution Center and care follow-up in a real browser against the real API and a real database (stack.mjs; launch gates are E2E-FIXTURE rows).
 * Staff steps run through the API as two different ops users. Run: CARE_PG=... node e2e/care/stack.mjs up && npx playwright test -c e2e/care/playwright.config.ts care-hub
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
const API = process.env.KX_CARE_API ?? "http://localhost:4742";
async function staffToken(user: "staffa" | "staffb") {
  const r = await fetch(`${PASSPORT}/auth?login_hint=${user}&client_id=kiorly-ops&redirect_uri=${encodeURIComponent("http://localhost/cb")}&state=s`, { redirect: "manual" });
  const code = new URL(r.headers.get("location")!).searchParams.get("code")!;
  const t = await (await fetch(`${PASSPORT}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code }) })).json();
  return t.access_token as string;
}
async function staff<T>(token: string, route: string, body?: unknown): Promise<T> {
  const r = await fetch(`${API}/api/v1/admin/resolution/${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  expect(r.ok, `${route} ${r.status}`).toBe(true);
  return (await r.json()) as T;
}
const check = async (page: Page, where: string, shot: string) => {
  expect(await axeSerious(page, "main"), where).toEqual([]);
  await noOverflow(page, where);
  await page.screenshot({ path: path.join(SHOTS, `${shot}.png`), fullPage: true });
};

test("a payment report goes from the patient through two staff members back to the patient (EN)", async ({ page }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  await signIn(page, "patient", "/help/cases");
  await page.getByLabel("What is it about?").selectOption("PAYMENT_OR_REFUND");
  const summary = `Charged twice for one visit ${Date.now()}`;
  await page.getByLabel("What happened?").fill(summary);
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByTestId("case-row").filter({ hasText: summary })).toContainText("Received");
  await check(page, "cases list", "cases-en-desktop");
  await page.getByTestId("case-row").filter({ hasText: summary }).getByRole("link").click();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  const id = page.url().split("/").pop()!;

  const [a, b] = [await staffToken("staffa"), await staffToken("staffb")];
  let k = await staff<{ version: number }>(a, `cases/${id}/take`, { version: 0 });
  await staff(a, `cases/${id}/evidence`, { kind: "PAYMENT", ref: "pay_e2e_fixture" });
  k = await staff<{ version: number }>(a, `cases/${id}/propose`, { version: k.version, outcome: "The duplicate charge was refunded in the sandbox" });
  await page.reload();
  await expect(page.getByText("Waiting for approval")).toBeVisible();
  await expect(page.getByText("duplicate charge was refunded")).toHaveCount(0);
  await staff(b, `cases/${id}/decision`, { version: k.version, decision: "APPROVE" });
  await page.reload();
  await expect(page.getByText("The duplicate charge was refunded in the sandbox")).toBeVisible();
  await check(page, "case detail", "case-resolved-en-desktop");
  await page.getByRole("button", { name: "Yes, it is fixed" }).click();
  await expect(page.getByText("Closed", { exact: true })).toBeVisible();
});

test("care follow-up on a phone in Arabic: medicine reminder, calendar and guide", async ({ browser }) => {
  if (!AXE) test.skip(true, "axe-core not found (set AXE_CORE_PATH)");
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar-EG", timezoneId: "Africa/Cairo" })).newPage();
  await signIn(page, "patient", "/my-care", { lang: "ar" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const name = `Vitamin D ${Date.now()}`;
  await page.getByLabel("اسم الدواء").fill(name);
  await page.getByRole("button", { name: "إضافة تذكير" }).click();
  await expect(page.getByTestId("medicines")).toContainText(name);
  await expect(page.getByTestId("calendar")).toContainText(name);
  const download = page.waitForEvent("download");
  await page.getByTestId("medicines").locator("li", { hasText: name }).getByRole("button", { name: "إضافة إلى تقويم الهاتف" }).click();
  expect((await download).suggestedFilename()).toBe("medicine.ics");
  await page.getByLabel("اكتب ما تريد فعله").fill("عايز نتيجة التحليل");
  await page.getByRole("button", { name: "أرشدني" }).click();
  await expect(page.getByTestId("guide-go")).toBeVisible();
  await check(page, "my care", "my-care-ar-phone");
  await page.getByTestId("medicines").locator("li", { hasText: name }).getByRole("button", { name: /إيقاف/ }).click();
  await expect(page.getByTestId("medicines")).not.toContainText(name);
});
