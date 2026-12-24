import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signInAs, stack, token } from "./session";

/**
 * Kiorly Pay patient web (WS5, 4 Dec 2026) on the PRIVATE stack started with KX_PAY_ORCHESTRATION=true, seeded by seed.mjs and seed-pay.mjs (UI_PG).
 * SIMULATED: the synthetic provider only. The "verified provider event" step writes the state a verified webhook would write; no provider is called.
 * The action-rendering journey serves each pay-contract CheckoutAction as a fixture (FIXTURE_TESTED), because only the synthetic redirect exists server-side today.
 * EN and AR, desktop and phone; axe (WCAG 2.0/2.1/2.2 A/AA) must report no serious or critical violation; no page errors; no horizontal overflow.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const AXE = path.resolve(here, "../../../../node_modules/axe-core/axe.min.js");
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } } as const;
const PG = process.env.UI_PG;

async function sql(q: string, args: unknown[] = []) {
  const db = new pg.Client({ connectionString: `${PG}/${process.env.UI_DB ?? "kx_ui_review"}${process.env.UI_REAL_PROVIDER_DIR ? "_provider" : ""}` }); await db.connect();
  try { return await db.query(q, args); } finally { await db.end(); }
}
async function serious(page: Page, step: string) {
  await page.mouse.move(1, 1); await page.waitForTimeout(300);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  await page.addScriptTag({ path: AXE });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v = await page.evaluate(async () => (await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } })).violations.map((x: any) => ({ id: x.id, impact: x.impact, t: x.nodes.slice(0, 2).map((n: any) => n.target.join(" ")) })));
  return (v as { id: string; impact: string; t: string[] }[]).filter((x) => x.impact === "serious" || x.impact === "critical").map((x) => `${step}: ${x.id} ${x.t.join(" | ")}`);
}
async function setup(page: Page, lang: string, vp: keyof typeof VIEWPORTS, name: string, sub: string) {
  const dir = path.join(here, "out", "pay", `${name}-${lang}-${vp}`); mkdirSync(dir, { recursive: true });
  await page.setViewportSize(VIEWPORTS[vp]);
  await page.addInitScript(([l]) => { try { localStorage.setItem("kx-lang", l); } catch { /* storage unavailable */ } }, [lang]);
  await signInAs(page, sub);
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  return { shot: (n: string) => page.screenshot({ path: path.join(dir, `${n}.png`), fullPage: true }), errors };
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

const I = { en: "Pay at any outlet before the time shown. Keep your receipt.", ar: "ادفع في أي منفذ قبل الموعد الموضح واحتفظ بالإيصال." };
const SOON = new Date(Date.now() + 2 * 86400_000).toISOString();
const FIXTURES: [string, Record<string, unknown>, string][] = [
  ["qr", { type: "qr", kind: "PROVIDER", content: "SYNTHETIC-QR-PAYLOAD-0001", expiresAt: SOON }, "pay-action-qr"],
  ["cash", { type: "cash_reference", reference: "7781 2290 41", amountMinor: 15000, currency: "EGP", expiresAt: SOON, instructions: I }, "pay-action-cash"],
  ["bank", { type: "bank_transfer", reference: "pay_ui_fx", beneficiaryLabel: "Synthetic Clinic LLC", accountMasked: "****1234", bankName: "Synthetic Bank", amountMinor: 15000, currency: "EGP", instructions: I }, "pay-action-bank"],
  ["challenge", { type: "auth_challenge", url: "https://acs.synthetic.invalid/3ds" }, "pay-action-challenge"],
  ["post-redirect", { type: "redirect", url: "https://pay.synthetic.invalid/session", method: "POST", fields: { session: "s_1" } }, "pay-redirect-form"],
  ["sdk", { type: "mobile_sdk_init", sdk: "synthetic-sdk", payload: { k: "v" } }, "pay-action-app-only"],
  ["embedded", { type: "embedded", clientSecret: "cs_synthetic" }, "pay-action-embedded"],
  ["terminal", { type: "terminal", terminalId: "t_1", displayMessage: { en: "Tap your card on the clinic's machine.", ar: "المس بطاقتك على ماكينة العيادة." } }, "pay-action-terminal"],
  ["pending", { type: "pending", pollAfterMs: 5000 }, "pay-action-pending"],
  ["unknown-type", { type: "teleport", url: "https://x.invalid" }, "pay-action-pending"],
  ["http-redirect", { type: "redirect", url: "http://evil.invalid/pay" }, "pay-action-pending"],
  ["expired", { type: "cash_reference", reference: "1", amountMinor: 1, currency: "EGP", expiresAt: "2020-01-01T00:00:00Z", instructions: I }, "pay-action-expired"],
];

for (const lang of ["en", "ar"] as const) for (const vp of ["desktop", "phone"] as const) {
  const tag = `${lang}_${vp}`;

  test(`pay: choose a method -> provider redirect -> return shows pending -> verified event shows paid (${lang} ${vp})`, async ({ page }) => {
    // a fresh synthetic payment per run: attempts are append-only (the database refuses to delete them), so a used payment is never reset
    const id = `pay_ui_${tag}_${Date.now().toString(36)}`;
    await sql(`INSERT INTO "PaymentIntent" (id, sub, "clinicId", "merchantId", "operatingModel", product, "productRef", "orderRef", "amountMinor", currency, psp, purpose, status, "captureMode", "idempotencyKey", "updatedAt") VALUES ($1,$2,'cl_ui_pay','m_kx_ui','MARKETPLACE','kiorex','BOOKING_DEPOSIT:bk_ui_1','BOOKING_DEPOSIT:bk_ui_1',15000,'EGP','unrouted','ORCHESTRATED','CREATED','AUTO',$3,now())`, [id, `ui_pay_${tag}`, `kiorex:cl_ui_pay:${id}`]);
    const { shot, errors } = await setup(page, lang, vp, "pay", `ui_pay_${tag}`);
    const bad: string[] = [];
    await page.goto(`/${lang}/payments/${id}`);
    await expect(page.getByTestId("pay-method-picker")).toBeVisible();
    await expect(page.getByTestId("pay-method-card")).toBeVisible();
    await expect(page.getByTestId("pay-method-wallet")).toBeVisible();
    await expect(page.getByTestId("payment-panel")).not.toContainText(/synth|paymob/i); // capability-driven, no provider names
    await expect(page.getByTestId("pay-confirm")).toBeDisabled();
    await shot("1-methods"); bad.push(...await serious(page, "methods"));
    await page.getByTestId("pay-method-card").click();
    await page.getByTestId("pay-confirm").click();
    await expect(page.getByTestId("pay-action-redirect")).toBeVisible();
    await expect(page.getByTestId("pay-redirect")).toHaveAttribute("href", /^https:\/\/synthetic\.invalid\/checkout\//);
    await expect(page.getByTestId("payment-panel")).toHaveAttribute("data-state", "REQUIRES_ACTION");
    await shot("2-redirect"); bad.push(...await serious(page, "redirect"));
    expect(await noOverflow(page), "no horizontal overflow").toBe(true);
    // back from the provider: never trusted, the state stays open until a verified event
    await page.goto(`/${lang}/payments/${id}?returned=1`);
    await expect(page.getByTestId("pay-returned")).toBeVisible();
    await expect(page.getByTestId("payment-panel")).toHaveAttribute("data-state", "REQUIRES_ACTION");
    await expect(page.getByTestId("pay-done")).toHaveCount(0);
    await shot("3-returned"); bad.push(...await serious(page, "returned"));
    await sql(`UPDATE "PaymentIntent" SET status='CAPTURED', "capturedAt"=now() WHERE id=$1`, [id]); // what a verified provider event writes (SIMULATED)
    await expect(page.getByTestId("pay-done")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("pay-returned")).toHaveCount(0);
    await shot("4-paid"); bad.push(...await serious(page, "paid"));
    expect(bad, bad.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test(`pay: every checkout action renders, unknown or unsafe ones as pending (${lang} ${vp}, fixtures)`, async ({ page }) => {
    const { shot, errors } = await setup(page, lang, vp, "actions", `ui_pay_${tag}`);
    const bad: string[] = [];
    for (const [name, action, testId] of FIXTURES) {
      await page.unroute("**/api/v1/me/payments/pay_fx");
      await page.route("**/api/v1/me/payments/pay_fx", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "pay_fx", orchestrated: true, state: "REQUIRES_ACTION", amount: { amountMinor: 15000, currency: "EGP" }, refundedMinor: 0, method: "card", nextAction: action, subject: { kind: "BOOKING_DEPOSIT", id: "bk_fx" }, refunds: [], createdAt: new Date().toISOString() }) }));
      await page.goto(`/${lang}/payments/pay_fx`);
      await expect(page.getByTestId(testId), name).toBeVisible();
      await expect(page.getByTestId("pay-done"), `${name} never shows paid`).toHaveCount(0);
      if (name === "unknown-type" || name === "http-redirect") await expect(page.locator('a[href*="invalid"]'), `${name} offers no link`).toHaveCount(0);
      if (name === "cash") { await expect(page.getByTestId("pay-cash-reference")).toHaveText("7781 2290 41"); await expect(page.getByTestId("payment-panel")).toContainText(lang === "ar" ? I.ar : I.en); }
      if (name === "bank") await expect(page.getByTestId("payment-panel")).toContainText("****1234");
      await shot(name); bad.push(...await serious(page, name));
      expect(await noOverflow(page), `${name}: no horizontal overflow`).toBe(true);
    }
    expect(bad, bad.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test(`pay: saved methods (remove) and refund status on the account (${lang} ${vp})`, async ({ page }) => {
    const sub = `ui_pay_${tag}`;
    await sql(`INSERT INTO "PaymentMethodToken" (id, "ownerKind", "ownerRef", "providerAccountId", "providerTokenRef", "methodFamily", brand, last4, "expMonth", "expYear") VALUES ($1,'PATIENT',$2,'acct_synth_ui',$3,'card','VISA','4242',12,2030) ON CONFLICT (id) DO UPDATE SET status='ACTIVE', "revokedAt"=NULL, "revokedBy"=NULL`, [`pmt_ui_${tag}`, sub, `syn_token_ui_${tag}`]);
    const { shot, errors } = await setup(page, lang, vp, "account", sub);
    const bad: string[] = [];
    await page.goto(`/${lang}/account`);
    await expect(page.getByTestId("link-payments")).toBeVisible();
    await page.getByTestId("link-payments").click();
    await expect(page.getByTestId("saved-method")).toHaveCount(1);
    await expect(page.getByTestId("saved-method")).toContainText("4242");
    await expect(page.getByTestId("account-payments")).not.toContainText("syn_token");
    await expect(page.getByTestId("refund-row")).toHaveCount(2);
    await expect(page.locator('[data-testid="refund-row"][data-status="SETTLED"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="refund-row"][data-status="REQUESTED"]')).toHaveCount(1);
    await shot("1-account-payments"); bad.push(...await serious(page, "account payments"));
    expect(await noOverflow(page), "no horizontal overflow").toBe(true);
    await page.getByTestId("saved-revoke").click();
    await expect(page.getByTestId("saved-revoke-dialog")).toBeVisible();
    await shot("2-remove-dialog"); bad.push(...await serious(page, "remove dialog"));
    await page.getByTestId("saved-revoke-confirm").click();
    await expect(page.getByTestId("saved-none")).toBeVisible();
    expect((await sql(`SELECT status, "revokedBy" FROM "PaymentMethodToken" WHERE id=$1`, [`pmt_ui_${tag}`])).rows[0]).toEqual({ status: "REVOKED", revokedBy: `patient:${sub}` });
    await page.goto(`/${lang}/payments/pay_ui_${tag}_ref`);
    await expect(page.getByTestId("pay-refunds")).toBeVisible();
    await expect(page.getByTestId("pay-refund")).toHaveCount(2);
    await shot("3-payment-refunds"); bad.push(...await serious(page, "payment refunds"));
    expect(bad, bad.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test(`pay: nurse home-visit booking -> deposit through the engine (purpose kept) -> payment page -> verified event shows paid (${lang} ${vp})`, async ({ page }) => {
    // needs the stack started with KX_PAY_MARKETPLACE_ORCHESTRATED=true and HOME_DEPOSIT_DEFAULT_MINOR=5000 (synthetic home deposit; the real amount is a business decision), and seed-pay.mjs (merchant for the nurse listing, cl_nurse)
    const sub = `ui_paybook_${tag}`;
    const s = stack(); const h = { authorization: `Bearer ${await token(sub)}`, "content-type": "application/json" };
    for (const purpose of ["MARKETPLACE_PROCESSING", "REMINDERS"]) await fetch(`${s.api}/api/v1/me/consents/${purpose}`, { method: "PUT", headers: h, body: JSON.stringify({ granted: true }) });
    if (!((await (await fetch(`${s.api}/api/v1/me/addresses`, { headers: h })).json()) as unknown[]).length) {
      const a = await (await fetch(`${s.api}/api/v1/me/addresses`, { method: "POST", headers: h, body: JSON.stringify({ label: "Home", governorate: "Cairo", district: "maadi", street: "Synthetic street 2", makeDefault: true }) })).json() as { id: string };
      expect((await fetch(`${s.api}/api/v1/me/addresses/${a.id}/confirm`, { method: "POST", headers: h })).status).toBe(200);
    }
    const { shot, errors } = await setup(page, lang, vp, "booking-deposit", sub);
    const bad: string[] = [];
    await page.goto(`/${lang}/doctors/lst_nurse?loc=home`);
    await page.getByTestId("doctor-name").waitFor();
    if (vp === "phone" && await page.getByTestId("open-booking").isVisible().catch(() => false)) await page.getByTestId("open-booking").click();
    await page.getByTestId("address-option").first().click();
    await page.getByTestId("slot-calendar").getByTestId("slot-button").first().click();
    await page.getByTestId("continue-booking").click();
    await expect(page.getByTestId("deposit-panel")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("consent-data").click();
    await page.getByTestId("confirm-booking").click();
    await expect(page).toHaveURL(/\/payments\/pay_/, { timeout: 20_000 }); // the orchestrated deposit is paid on its payment page
    const id = page.url().split("/payments/")[1].split(/[?#]/)[0];
    const row = (await sql(`SELECT purpose, product, "bookingId", "providerAccountId" FROM "PaymentIntent" WHERE id=$1`, [id])).rows[0];
    expect(row).toMatchObject({ purpose: "DEPOSIT", product: "kiorex", providerAccountId: "acct_synth_ui" }); // purpose and accounting kept, provider step orchestrated
    await expect(page.getByTestId("payment-panel")).toHaveAttribute("data-state", "REQUIRES_ACTION");
    await expect(page.getByTestId("pay-redirect")).toHaveAttribute("href", /^https:\/\/synthetic\.invalid\/checkout\//);
    await shot("1-deposit-payment"); bad.push(...await serious(page, "deposit payment"));
    await page.goto(`/${lang}/payments/${id}?returned=1`);
    await expect(page.getByTestId("pay-returned")).toBeVisible();
    await sql(`UPDATE "PaymentIntent" SET status='CAPTURED', "capturedAt"=now() WHERE id=$1`, [id]); // what a verified provider event writes (SIMULATED)
    await expect(page.getByTestId("pay-done")).toBeVisible({ timeout: 15_000 });
    await shot("2-deposit-paid"); bad.push(...await serious(page, "deposit paid"));
    expect(bad, bad.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });
}
