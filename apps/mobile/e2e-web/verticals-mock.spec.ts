import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";

/** Imaging, Dental, Home visit (Nurse) and Lab corrections in the patient app, every API answer mocked (verticals.config.ts). EN and AR screenshots per screen. */
const SHOTS = process.env.SHOTS_DIR ?? join(__dirname, "../docs-screenshots/verticals/");
mkdirSync(SHOTS, { recursive: true });
const J = (body: unknown, status = 200) => ({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }, body: JSON.stringify(body) });
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const DOC = { centreName: "Nile Imaging Centre", accession: "ACC-1001", modality: "CT", procedure: "CT head", language: "en", technique: "Non-contrast axial acquisition.", findings: "No acute intracranial abnormality.", impression: "Normal CT head.", versionNo: 2, kind: "FINAL", reason: null, signedBy: "Dr Hany Radiologist", signedAt: day(-1), contentHash: "c".repeat(64), verificationCode: "DEMO-4F2A", verifyUrl: "https://verify.mock.test/r", state: "RELEASED" };
const FLAGS = ["kiorly.pay_deposits", "kiorly.marketplace", "kiorly.record_vault", "kiorly.radiology_bookings", "dental.patient_app", "kiorly.home_visits", "kiorly.lab_bookings", "kiorly.pharmacy_orders"];
const HOME_BOOKING = { id: "bk_home", status: "CONFIRMED", startsAt: day(0), endsAt: day(0.05), providerId: "p1", typeId: "t1", channel: "MARKETPLACE", serviceLocation: "HOME", visitDistrict: "nasr-city", doctor: { id: "p1", nameEn: "Nurse Nadia Samir", nameAr: "الممرضة نادية سمير", specialty: "nursing", photoUrl: null }, depositStatus: "NONE", depositAmountMinor: 0,
  home: { district: "nasr-city", steps: ["CONFIRMED", "ON_THE_WAY", "ARRIVED", "FINISHED"].map((key, i) => ({ key, reached: i < 2, at: i < 2 ? day(-0.02) : null })), trackingEnabled: true, eta: { minutes: 14, shared: true }, assignee: { displayName: "Nurse Nadia", photoUrl: null, badge: { en: "Verified nurse", ar: "ممرضة موثّقة" }, profession: "NURSE" }, address: { masked: true, district: "nasr-city" } } };
const R: Record<string, unknown> = {
  "GET /flags/effective": { market: "EG", flags: Object.fromEntries(FLAGS.map((k) => [k, { enabled: true, reason: "e2e" }])) },
  "GET /me/imaging/reports": { items: [{ facilityId: "f1", facilityName: "Nile Imaging Centre", reportId: "rep_1", versionNo: 2, state: "RELEASED", accession: "ACC-1001", modality: "CT", signedAt: day(-1) }], unavailable: [] },
  "GET /me/imaging/reports/f1/rep_1": { facilityId: "f1", facilityName: "Nile Imaging Centre", reportId: "rep_1", document: DOC, imagesAvailable: true },
  "POST /me/imaging/reports/f1/rep_1/images": { viewerUrl: "https://viewer.mock.test/study?t=x", expiresInSeconds: 300, forReviewOnly: true },
  "GET /me/dental": { items: [{ id: "l1", linkId: "l1", clinic: { id: "c1", name: "Smile Dental Clinic" }, plans: [{ id: "pl1", version: 2, state: "PRESENTED", currency: "EGP", totalMinor: 450000, phases: [{ phase: 1, items: [{ id: "it1", procedureCode: "D2740", tooth: 36, surfaces: [], status: "PLANNED", sessionsPlanned: 2, sessionsDone: 0, priceMinor: 350000 }, { id: "it2", procedureCode: "D1110", status: "DONE", sessionsPlanned: 1, sessionsDone: 1, priceMinor: 100000 }] }] }], appointments: [{ id: "ap1", start: day(5), end: day(5.03), state: "BOOKED", reason: "Crown preparation" }], recalls: [{ id: "rc1", kind: "HYGIENE", dueOn: day(90).slice(0, 10) }] }] },
  "GET /me/dental/links": { items: [{ id: "l1", clinicName: "Smile Dental Clinic", orgRef: "smile" }] },
  "POST /me/dental/links/l1/appointment-request": { id: "l1:request", duplicate: false },
  "GET /me/wallet/reports": { items: [
    { id: "w_new", kind: "LAB_STRUCTURED", title: "Lipid profile", source: "LAB", verifyStatus: "VERIFIED", withdrawn: false, withdrawnReason: null, reportVersion: 2, performingLab: { name: "Al-Noor Lab" }, collectedAt: day(-2), signedAt: day(-1), itemCount: 2 },
    { id: "w_old", kind: "LAB_STRUCTURED", title: "Lipid profile", source: "LAB", verifyStatus: "SUPERSEDED", withdrawn: false, withdrawnReason: null, reportVersion: 1, performingLab: { name: "Al-Noor Lab" }, collectedAt: day(-2), signedAt: day(-2), itemCount: 2 }] },
  "GET /me/wallet/reports/w_new": { id: "w_new", kind: "LAB_STRUCTURED", title: "Lipid profile", source: "LAB", verifyStatus: "VERIFIED", withdrawn: false, withdrawnReason: null, reportVersion: 2, performingLab: { name: "Al-Noor Lab" }, collectedAt: day(-2), signedAt: day(-1), itemCount: 2, verification: { status: "VERIFIED", verifyRef: "V-1" }, results: [{ analyteName: "LDL cholesterol", value: 3.1, unit: "mmol/L", refLow: 0, refHigh: 3.4 }, { analyteName: "Triglycerides", value: 1.4, unit: "mmol/L", refLow: 0, refHigh: 1.7 }] },
  "GET /me/wallet/reports/w_old": { id: "w_old", kind: "LAB_STRUCTURED", title: "Lipid profile", source: "LAB", verifyStatus: "SUPERSEDED", withdrawn: false, withdrawnReason: null, reportVersion: 1, performingLab: { name: "Al-Noor Lab" }, collectedAt: day(-2), signedAt: day(-2), itemCount: 2, verification: { status: "SUPERSEDED", verifyRef: null }, results: [{ analyteName: "LDL cholesterol", value: 4.3, unit: "mmol/L", refLow: 0, refHigh: 3.4, flag: "H" }, { analyteName: "Triglycerides", value: 1.4, unit: "mmol/L", refLow: 0, refHigh: 1.7 }] },
  "GET /me/wallet/trends": { items: [] }, "GET /me/wallet/shares": [],
  "GET /bookings/bk_home": HOME_BOOKING, "GET /bookings": [HOME_BOOKING],
};
async function mockAll(page: Page, calls: string[]) {
  await page.context().route(/\.mock\.test\//, async (r) => {
    const req = r.request(); const u = new URL(req.url()); if (req.method() === "OPTIONS") return r.fulfill(J({}));
    if (/viewer\.mock\.test/.test(u.host)) return r.fulfill({ status: 200, contentType: "text/html", body: "<h1>Viewer</h1>" });
    const k = `${req.method()} ${u.pathname.replace(/^\/api\/v1/, "")}`; if (req.method() !== "GET") calls.push(k);
    if (k in R) return r.fulfill(J(R[k]));
    return r.fulfill(J({ statusCode: 404, code: "NOT_FOUND", message: "not mocked" }, 404));
  });
}
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function seed(page: Page, lang: "en" | "ar") {
  const token = `${b64({ alg: "none" })}.${b64({ sub: "pat_1", name: "Amira Hassan", roles: ["patient"], exp: Math.floor(Date.now() / 1000) + 86_400 })}.sig`;
  await page.addInitScript(([t, l]) => { sessionStorage.setItem("kx-passport-tokens", JSON.stringify({ accessToken: t, expiresAt: Date.now() + 86_400_000 })); localStorage.setItem("kx-lang", l); }, [token, lang] as const);
}
const shot = async (page: Page, name: string) => { await page.waitForTimeout(1500); await page.screenshot({ path: `${SHOTS}${name}.png` }); };

for (const lang of ["en", "ar"] as const) {
  test.describe(`patient verticals (${lang})`, () => {
    test("imaging: released report, verification code, viewer through a signed https link", async ({ page }) => {
      const calls: string[] = []; await mockAll(page, calls); await seed(page, lang);
      await page.goto("/imaging/results"); await expect(page.getByTestId("imaging-results")).toBeVisible(); await expect(page.getByTestId("imaging-report").first()).toBeVisible();
      await shot(page, `patient-imaging-results-${lang}`);
      await page.goto("/imaging/report/f1/rep_1"); await expect(page.getByTestId("imaging-report-body")).toBeVisible(); await expect(page.getByTestId("imaging-report-verify")).toContainText("DEMO-4F2A");
      await shot(page, `patient-imaging-report-${lang}`);
      const popup = page.waitForEvent("popup"); await page.getByTestId("imaging-report-images").click();
      const v = await popup; await v.waitForURL(/https:\/\/viewer\.mock\.test\/study/); await v.close();
      expect(calls).toContain("POST /me/imaging/reports/f1/rep_1/images");
    });
    test("dental: treatment plan, next visit, recall, ask for a visit", async ({ page }) => {
      const calls: string[] = []; await mockAll(page, calls); await seed(page, lang);
      await page.goto("/dental"); await expect(page.getByTestId("dental-plan").first()).toBeVisible(); await expect(page.getByTestId("dental-next-visit")).toBeVisible();
      await shot(page, `patient-dental-${lang}`);
      await page.getByTestId("dental-request").click();
      await expect(page.getByTestId("dental-request-result")).toBeVisible();
      expect(calls).toContain("POST /me/dental/links/l1/appointment-request");
    });
    test("home visit: tracking timeline with the assigned nurse and ETA", async ({ page }) => {
      await mockAll(page, []); await seed(page, lang);
      await page.goto("/appointment/bk_home"); await expect(page.getByTestId("appointment")).toBeVisible(); await expect(page.getByTestId("home-badge")).toBeVisible();
      await shot(page, `patient-home-visit-tracking-${lang}`);
    });
    test("lab: a corrected report is current; the old version is history and cannot be shared", async ({ page }) => {
      await mockAll(page, []); await seed(page, lang);
      await page.goto("/wallet"); const items = page.getByTestId("wallet-item"); await expect(items).toHaveCount(2);
      await expect(items.nth(0).getByTestId("wallet-item-state")).toHaveText(lang === "en" ? "Corrected (version 2)" : "مُصحَّح (الإصدار 2)");
      await expect(items.nth(1).getByTestId("wallet-item-state")).toHaveText(lang === "en" ? "Replaced by a correction" : "استُبدل بتصحيح");
      await expect(items.nth(1).getByRole("button")).toHaveCount(0);
      await shot(page, `patient-lab-corrected-list-${lang}`);
      await page.goto("/wallet/w_old"); await expect(page.getByTestId("superseded-banner")).toBeVisible();
      await shot(page, `patient-lab-superseded-report-${lang}`);
      await page.goto("/wallet/w_new"); await expect(page.getByTestId("corrected-banner")).toBeVisible();
    });
  });
}

/** Kiorly Pay (WS5): one payment from choosing a method to the signed result, the standard actions, saved methods, refunds, and the off state. */
const PAY = (state: string, nextAction: unknown, extra: Record<string, unknown> = {}) => ({ id: "pay_1", orchestrated: true, state, amount: { amountMinor: 50000, currency: "EGP" }, refundedMinor: 0, method: null, nextAction, subject: { kind: "BOOKING_DEPOSIT", id: "bk_1" }, refunds: [], createdAt: day(-0.01), ...extra });
async function payRoutes(page: Page, seq: unknown[], calls: string[], extra: Record<string, unknown> = {}) {
  let n = 0;
  await page.context().route(/kiorly\.mock\.test\/api\/v1\/me\/(payments|saved-methods|refunds)/, async (r) => {
    const req = r.request(); const u = new URL(req.url()); const k = `${req.method()} ${u.pathname.replace(/^\/api\/v1/, "")}`;
    if (req.method() === "OPTIONS") return r.fulfill(J({}));
    if (req.method() !== "GET") calls.push(k);
    if (k in extra) { const v = extra[k] as { __status?: number; body?: unknown }; return v && typeof v === "object" && "__status" in v ? r.fulfill(J(v.body, v.__status)) : r.fulfill(J(v)); }
    if (k === "GET /me/payments/pay_1/methods") return r.fulfill(J({ methods: [{ method: "card", brandingRequired: [] }, { method: "wallet", brandingRequired: [] }, { method: "cash_reference", brandingRequired: [] }] }));
    if (k === "POST /me/payments/pay_1/confirm") { n = 1; return r.fulfill(J(seq[1])); }
    if (k === "GET /me/payments/pay_1") { const v = seq[Math.min(n, seq.length - 1)]; if (n > 0 && n < seq.length - 1) n++; return r.fulfill(J(v)); }
    return r.fulfill(J({ statusCode: 404, code: "NOT_FOUND" }, 404));
  });
}
for (const lang of ["en", "ar"] as const) {
  test.describe(`patient Kiorly Pay (${lang})`, () => {
    test("card: methods from the server, redirect action, paid only when the server says so", async ({ page }) => {
      test.setTimeout(120_000);
      const calls: string[] = []; await mockAll(page, []); await seed(page, lang);
      await payRoutes(page, [PAY("REQUIRES_METHOD", { type: "none" }), PAY("REQUIRES_ACTION", { type: "redirect", url: "https://pay.mock.test/checkout/1" }, { method: "card" }), PAY("SUCCEEDED", { type: "none" }, { method: "card" })], calls);
      await page.goto("/pay/pay_1"); await expect(page.getByTestId("pay-method-card")).toBeVisible();
      await shot(page, `patient-pay-methods-${lang}`);
      await page.getByTestId("pay-method-card").click(); await page.getByTestId("pay-start").click();
      await expect(page.getByTestId("pay-action-redirect")).toBeVisible();
      await shot(page, `patient-pay-redirect-${lang}`);
      expect(calls).toEqual(["POST /me/payments/pay_1/confirm"]);
      await expect(page.getByTestId("pay-done")).toBeVisible({ timeout: 60_000 }); // the app polls with backoff; only the server read flips it
      await shot(page, `patient-pay-paid-${lang}`);
    });
    test("cash reference and QR actions render; pending until the signed state", async ({ page }) => {
      await mockAll(page, []); await seed(page, lang);
      const ref = { type: "cash_reference", reference: "7788 1234 99", amountMinor: 50000, currency: "EGP", expiresAt: day(2), instructions: { en: "Pay at any outlet with this reference.", ar: "ادفع في أي منفذ بهذا الرقم المرجعي." } };
      await payRoutes(page, [PAY("REQUIRES_ACTION", ref, { method: "cash_reference" })], []);
      await page.goto("/pay/pay_1"); await expect(page.getByTestId("pay-action-cash")).toBeVisible(); await expect(page.getByTestId("pay-reference")).toHaveText("7788 1234 99");
      await expect(page.getByTestId("pay-done")).toHaveCount(0);
      await shot(page, `patient-pay-cash-reference-${lang}`);
      await page.unrouteAll({ behavior: "ignoreErrors" }); await page.context().unrouteAll({ behavior: "ignoreErrors" });
      await mockAll(page, []); await payRoutes(page, [PAY("REQUIRES_ACTION", { type: "qr", kind: "PROVIDER", content: "00020101021226580014EG.INSTAPAY" }, { method: "qr" })], []);
      await page.goto("/pay/pay_1"); await expect(page.getByTestId("pay-action-qr")).toBeVisible();
      await shot(page, `patient-pay-qr-${lang}`);
    });
    test("saved methods (revoke) and refunds", async ({ page }) => {
      const calls: string[] = []; await mockAll(page, []); await seed(page, lang);
      await payRoutes(page, [PAY("SUCCEEDED", { type: "none" })], calls, {
        "GET /me/saved-methods": { savedMethods: [{ id: "tok_1", methodFamily: "card", brand: "Visa", last4: "4242", expMonth: 8, expYear: 2029, status: "ACTIVE", createdAt: day(-30) }] },
        "POST /me/saved-methods/tok_1/revoke": { revoked: true },
        "GET /me/refunds": { refunds: [{ id: "rf_1", paymentId: "pay_1", amountMinor: 20000, currency: "EGP", status: "PENDING", requestedAt: day(-1), settledAt: null, failedAt: null, subject: { kind: "BOOKING_DEPOSIT", id: "bk_1" } }] },
      });
      await page.goto("/pay/methods"); await expect(page.getByTestId("pay-saved-card-tok_1")).toBeVisible(); await expect(page.getByTestId("pay-refund-rf_1")).toBeVisible();
      await shot(page, `patient-pay-saved-refunds-${lang}`);
      await page.getByTestId("pay-revoke-tok_1").click(); await page.getByTestId("pay-revoke-confirm").click();
      await expect.poll(() => calls).toContain("POST /me/saved-methods/tok_1/revoke");
    });
    test("an orchestrated appointment deposit opens the payment screen (not the hosted page)", async ({ page }) => {
      const calls: string[] = []; await mockAll(page, []); await seed(page, lang);
      await payRoutes(page, [PAY("REQUIRES_METHOD", { type: "none" })], calls);
      await page.context().route(/kiorly\.mock\.test\/api\/v1\/bookings\/bk_dep(\/deposit-checkout)?$/, (r) => {
        if (r.request().method() === "OPTIONS") return r.fulfill(J({}));
        if (r.request().method() === "POST") { calls.push("POST deposit-checkout"); return r.fulfill(J({ paymentId: "pay_1", checkoutUrl: null, orchestrated: true, amountMinor: 50000, currency: "EGP" })); }
        return r.fulfill(J({ ...HOME_BOOKING, id: "bk_dep", startsAt: day(2), endsAt: day(2.05), serviceLocation: "IN_CLINIC", home: null, timeline: [{ status: "CONFIRMED", at: day(-0.01) }], depositStatus: "REQUIRED", depositAmountMinor: 50000 }));
      });
      await page.goto("/appointment/bk_dep"); await page.getByTestId("pay-deposit").click();
      await page.waitForURL(/\/pay\/pay_1/); await expect(page.getByTestId("pay-method-card")).toBeVisible();
      expect(calls).toEqual(["POST deposit-checkout"]);
    });
    test("dental: pay part of an invoice, checkout action, paid only from the status read", async ({ page }) => {
      test.setTimeout(120_000);
      const calls: { k: string; body: unknown; key?: string }[] = []; let reads = 0;
      await mockAll(page, []); await seed(page, lang);
      const INV = { invoiceId: "inv_1", number: "INV-2026-0012", planId: "pl1", currency: "EGP", issuedAt: day(-3), totalMinor: 150000, paidMinor: 50000, balanceMinor: 100000, startedMinor: 0, payableMinor: 100000, instalments: [] };
      const PMT = (status: string) => ({ intentId: "di_1", invoiceId: "inv_1", purpose: "PARTIAL", model: "STANDALONE", amountMinor: 50000, currency: "EGP", status, capturedMinor: status === "SUCCEEDED" ? 50000 : 0, refundedMinor: 0, payUrl: "https://pay.mock.test/l/di_1", createdAt: day(-0.001), refunds: [] });
      await page.context().route(/kiorly\.mock\.test\/api\/v1\/me\/dental\/links\/l1\/(invoices|payments|refunds)/, async (r) => {
        const req = r.request(); const u = new URL(req.url()); const k = `${req.method()} ${u.pathname.replace(/^\/api\/v1/, "")}`;
        if (req.method() === "OPTIONS") return r.fulfill(J({}));
        if (req.method() === "POST") { calls.push({ k, body: req.postDataJSON(), key: req.headers()["idempotency-key"] }); return r.fulfill(J({ intentId: "di_1", invoiceId: "inv_1", purpose: "PARTIAL", amountMinor: 50000, currency: "EGP", status: "REQUIRES_ACTION", nextAction: { type: "redirect", url: "https://pay.mock.test/l/di_1" } })); }
        if (k === "GET /me/dental/links/l1/invoices") return r.fulfill(J({ invoices: [INV] }));
        if (k === "GET /me/dental/links/l1/payments/di_1") { reads++; return r.fulfill(J(PMT(reads >= 2 ? "SUCCEEDED" : "REQUIRES_ACTION"))); }
        return r.fulfill(J({ refunds: [] }));
      });
      await page.goto("/dental"); await expect(page.getByTestId("dental-invoice-inv_1")).toBeVisible();
      await shot(page, `patient-dental-invoice-${lang}`);
      await page.getByTestId("dental-pay-inv_1").click(); await page.getByTestId("dental-pay-amount").fill("500"); await page.getByTestId("dental-pay-method-card").click();
      await shot(page, `patient-dental-pay-sheet-${lang}`);
      await page.getByTestId("dental-pay-confirm").click();
      await page.waitForURL(/\/dental\/payment\/l1\/di_1/); await expect(page.getByTestId("pay-action-redirect")).toBeVisible();
      expect(calls.map((c) => [c.k, c.body])).toEqual([["POST /me/dental/links/l1/invoices/inv_1/payments", { method: "card", channel: "web", amountMinor: 50000 }]]);
      expect(calls[0]!.key).toMatch(/^app\.dental\.inv_1\./);
      await expect(page.getByTestId("dental-payment-done")).toBeVisible({ timeout: 60_000 });
      await shot(page, `patient-dental-paid-${lang}`);
    });
    test("off: the server's FEATURE_DISABLED shows unavailable, nothing else", async ({ page }) => {
      await mockAll(page, []); await seed(page, lang);
      await payRoutes(page, [], [], { "GET /me/payments/pay_1": { __status: 403, body: { statusCode: 403, code: "FEATURE_DISABLED", message: "off", key: "KX_PAY_ORCHESTRATION" } } });
      await page.goto("/pay/pay_1"); await expect(page.getByTestId("unavailable")).toBeVisible(); await expect(page.getByTestId("pay-start")).toHaveCount(0);
    });
  });
}
