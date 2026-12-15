import { expect, test } from "@playwright/test";
import { API, bearer, hdr, labEvent, labFacility, noOverflow, payFromPage, setGates, setLang, signedPost, signIn, sql } from "./dx-helpers";

/**
 * Diagnostics patient flows on the private stack (playwright.dx.config.ts). Order matters (serial): flag OFF first, then the launch-locked flags get TEST-FIXTURE gate rows.
 * "Wallet" here is the Diagnostic Wallet (structured results and shares); lab bookings are paid with Kiorly Pay (sandbox fake checkout): there is no stored-value payment method for labs.
 */
test.describe.configure({ mode: "serial" });
let token = "";
const NOW = () => new Date().toISOString();
let paidBooking = ""; let ordersBefore = 0;
const bookingPartnerId = (id: string) => sql(`SELECT "partnerOrderId" FROM "LabBooking" WHERE id='${id}'`).trim();

test.beforeAll(async () => { await setGates(false); });
test.beforeEach(async ({ page }) => {
  await setLang(page, "en");
  await signIn(page, "/");
  token = await bearer(page);
  await page.request.put(`${API}/api/v1/me/profile`, { headers: hdr(token), data: { nameEn: "Amira Samy" } });
  await page.request.put(`${API}/api/v1/me/consents/MARKETPLACE_PROCESSING`, { headers: hdr(token), data: { granted: true } });
});

test("flag OFF: every diagnostics API is refused with FEATURE_DISABLED and every screen says unavailable", async ({ page }) => {
  for (const p of ["/api/v1/lab/compare?tests=CBC", "/api/v1/me/wallet/reports", "/api/v1/me/lab-orders"]) {
    const r = await page.request.get(`${API}${p}`, { headers: hdr(token) });
    expect([403, 404], p).toContain(r.status());
    expect(((await r.json()) as { code?: string }).code, p).toBe("FEATURE_DISABLED");
  }
  const intake = await signedPost(page, "ext_doc_1", "0123456789abcdef0123456789abcdef", "/api/v1/lab-orders/intake", { patientRef: "x", tests: [], prescriber: {} });
  expect(intake.status()).toBe(403);
  expect(((await intake.json()) as { key?: string }).key).toBe("kiorex.lab_order_intake");
  for (const [route, key] of [["/lab", "kiorex.lab_bookings"], ["/lab/compare", "kiorex.lab_compare"], ["/wallet", "kiorex.diagnostic_wallet"], ["/lab/orders", "kiorex.lab_orders"]] as const) {
    await page.goto(route);
    await expect(page.getByTestId("feature-unavailable").first(), route).toBeVisible();
    await expect(page.getByTestId("feature-unavailable").first()).toHaveAttribute("data-feature", key);
    await expect(page.getByTestId("compare-lab")).toHaveCount(0);
    await expect(page.getByTestId("wallet-item")).toHaveCount(0);
  }
});

test.describe("flags ON", () => {
  test.beforeAll(async () => { await setGates(true); });

  test("browse and compare labs: complete coverage first, partial lab says what is missing, accreditation only when verified, order never by commission", async ({ page }) => {
    const lab1 = { labId: "lab_1", name: "Nile Lab", accreditationBody: "Synthetic Accreditation Body", accreditationValidUntil: "2099-01-01T00:00:00Z", accreditationScope: ["CBC"], lat: 30.04, lng: 31.23, homeCollection: true, hours: { mon: ["00:00-23:59"] } };
    expect((await labFacility(page, { ...lab1, verification: "REVOKED" })).status()).toBe(200); // start of every run: not verified (the stack may be re-used)
    await page.goto("/lab/compare");
    await page.getByTestId("compare-input").fill("CBC,TSH");
    await page.getByTestId("compare-go").click();
    await expect(page.getByTestId("compare-lab").first()).toBeVisible();
    const labs = page.getByTestId("compare-lab");
    expect(await labs.count()).toBeGreaterThanOrEqual(3);
    await expect(page.getByTestId("compare-rank-note")).toBeVisible();
    await expect(page.getByTestId("compare-missing")).toHaveCount(1); // Partial Lab lacks TSH, listed under partial coverage
    await expect(page.locator('[data-lab="lab_3"]')).toContainText(/TSH/);
    await expect(page.locator('[data-lab="lab_1"] [data-testid="compare-not-verified"]')).toBeVisible(); // no facility record yet
    await expect(page.locator('[data-lab="lab_1"]')).toContainText(/350|350\.00/); // 150 + 200 EGP tests, plus any collection fee shown separately
    // the Lab feeds a VERIFIED, unexpired facility record: the accreditation line appears, nothing else changes the order
    const before = await labs.evaluateAll((els) => els.map((e) => e.getAttribute("data-lab")));
    const r = await labFacility(page, { ...lab1, verification: "VERIFIED" });
    expect(r.status()).toBe(200);
    await page.reload();
    await expect(page.locator('[data-lab="lab_1"] [data-testid="compare-accredited"]')).toContainText("Synthetic Accreditation Body");
    expect(await page.getByTestId("compare-lab").evaluateAll((els) => els.map((e) => e.getAttribute("data-lab")))).toEqual(before);
    await expect(page.locator('[data-lab="lab_2"] [data-testid="compare-not-verified"]')).toBeVisible();
  });

  test("order from the comparison, pay with the Kiorly Pay sandbox fake checkout, result released and critical value shown in the wallet", async ({ page }) => {
    await page.request.put(`${API}/api/v1/me/record-sharing/LAB_RESULTS`, { headers: hdr(token), data: { granted: true } });
    await page.goto("/lab/compare?tests=CBC,TSH");
    await page.locator('[data-lab="lab_1"] [data-testid="compare-choose"]').click();
    await expect(page).toHaveURL(/\/lab\?labId=lab_1/);
    await expect(page.getByTestId("lab-test").first()).toBeVisible();
    await page.getByTestId("lab-test").first().waitFor();
    await expect(page.getByTestId("lab-summary")).toContainText(/Complete blood count|CBC/); // exactly the compared tests are preselected
    await page.getByTestId("collect-home").click();
    await page.getByTestId("lab-slot").first().click();
    await page.getByLabel(/Address|address|العنوان/).first().fill("1 Nile St");
    await page.getByTestId("lab-book").click();
    await expect(page).toHaveURL(/\/lab\/bookings\//);
    const id = page.url().split("/").pop()!; paidBooking = id;
    await expect(page.getByTestId("lab-status")).toContainText(/Awaiting payment|payment/i);
    await expect(page.getByTestId("mock-notice").first()).toBeVisible(); // sandbox is said honestly
    await payFromPage(page);
    await expect(page.getByTestId("lab-status")).toContainText(/Paid|Sent|Submitted/i, { timeout: 40_000 });
    await expect.poll(() => bookingPartnerId(id), { timeout: 30_000 }).not.toBe("");
    const oid = bookingPartnerId(id);
    // the Lab validates and releases: the report link arrives, then the structured values with provenance
    const sub = sql(`SELECT sub FROM "LabBooking" WHERE id='${id}'`).trim();
    await labEvent(page, "LabResultReleased", { reportId: `rep_${id}`, orderId: oid, labId: "lab_1", patientRef: sub, reportVersion: 1, signedAt: NOW(), secureLink: "https://lab.invalid/r/abc", channels: ["KIOREX_VAULT"] });
    await page.reload();
    await expect(page.getByTestId("lab-result-ready")).toBeVisible({ timeout: 20_000 });
    const shared = await labEvent(page, "LabStructuredResultsShared", { reportId: `rep_${id}`, orderId: oid, reportVersion: 1, patientRef: sub, consentToken: "ct_synthetic", verifyRef: "vr_synthetic", performingLab: { labId: "lab_1", name: "Nile Lab", branch: "Maadi" }, collectedAt: NOW(), releasedAt: NOW(),
      items: [{ testCode: "GLU", loincNum: "2345-7", analyteName: "Glucose", valueType: "NUMERIC", value: 90, unit: "mg/dL", refLow: 70, refHigh: 100, flag: "NORMAL", method: "Hexokinase" }, { testCode: "K", loincNum: "2823-3", analyteName: "Potassium", valueType: "NUMERIC", value: 6.8, unit: "mmol/L", refLow: 3.5, refHigh: 5.1, flag: "CRITICAL_HIGH", method: "ISE" }] });
    expect(shared.status).toBe("APPLIED");
    await page.goto("/wallet");
    await expect(page.getByTestId("wallet-item").first()).toBeVisible();
    await expect(page.getByTestId("wallet-item").first()).toHaveAttribute("data-verify", "VERIFIED");
    await page.getByTestId("wallet-open").first().click();
    await expect(page.getByTestId("results-table")).toBeVisible();
    const rows = page.getByTestId("result-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "Potassium" })).toContainText("CRITICAL_HIGH"); // the critical value is flagged, original value and unit untouched
    await expect(rows.filter({ hasText: "Potassium" })).toContainText("6.8");
    await expect(rows.filter({ hasText: "Glucose" })).toContainText("Hexokinase");
    const dl = page.waitForEvent("download");
    await page.getByTestId("pdf-download").click();
    expect((await dl).suggestedFilename()).toMatch(/\.pdf$/i);
    // trends tab and a secure share link
    await page.goto("/wallet");
    await page.getByTestId("tab-trends").click();
    await expect(page.getByTestId("trend-rule")).toBeVisible();
    await page.getByTestId("tab-reports").click();
    await page.getByTestId("wallet-item").first().getByRole("checkbox").click();
    await page.getByTestId("tab-shares").click();
    await page.getByTestId("share-create").click();
    await expect(page.getByTestId("share-link")).toContainText(/\/wallet\/shared\//);
  });

  test("a second booking is cancelled before payment (no charge, no order to the lab)", async ({ page }) => {
    await page.goto("/lab?labId=lab_2&tests=CBC");
    await expect(page.getByTestId("lab-summary")).toContainText(/Complete blood count/);
    await page.getByTestId("lab-slot").first().click();
    await page.getByTestId("lab-book").click();
    await expect(page).toHaveURL(/\/lab\/bookings\//);
    await page.getByTestId("cancel-lab").click();
    await expect(page.getByTestId("lab-status")).toContainText(/Cancelled/i, { timeout: 20_000 });
  });

  test("telemedicine order: the doctor's electronic order appears, one tap to compare exactly those tests, nothing is booked or charged", async ({ page }) => {
    const list = (await (await page.request.get(`${API}/api/v1/search/providers`)).json()) as { items: { id: string; defaultTypeId: string; nextSlots: { startsAt: string; endsAt: string }[] }[] };
    const cand = list.items.flatMap((i) => (i.nextSlots ?? []).map((s) => ({ pid: i.id, typeId: i.defaultTypeId, slot: s })));
    expect(cand.length, "provider with slots from the fake clinic").toBeGreaterThan(0);
    let bk = ""; let pid = "";
    for (const c of cand) {
      const h = await page.request.post(`${API}/api/v1/bookings`, { headers: hdr(token), data: { providerId: c.pid, typeId: c.typeId, ...c.slot } });
      if (h.ok()) { bk = ((await h.json()) as { id: string }).id; pid = c.pid; break; }
    }
    expect(bk, "held a slot").not.toBe("");
    expect((await page.request.post(`${API}/api/v1/bookings/${bk}/confirm`, { headers: hdr(token), data: { marketplaceConsent: true, remindersConsent: true } })).ok()).toBeTruthy();
    sql(`UPDATE "BookingIntent" SET telehealth='{"sessionId":"ths_dx","joinUrl":"https://clinic.invalid/join/abc","state":"SCHEDULED"}'::jsonb WHERE id='${bk}'`);
    const clinician = sql(`SELECT "clinicianId" FROM "Provider" WHERE id='${pid}'`).trim();
    const path = `/api/v1/telemedicine/clinician/bookings/${bk}/lab-orders`;
    const issue = await signedPost(page, "ff_kiorly-clinic_dev", "ff_dev_secret_change_me", path, { labOrderId: `lo_dx_${Date.now()}`, tests: [{ code: "CBC", nameEn: "Complete blood count", nameAr: "صورة دم كاملة", fasting: false }, { code: "TSH", nameEn: "TSH", fasting: true }], prescriber: { id: clinician, name: "Dr Synthetic", licenceNo: "LIC-1", licenceVerified: true, profession: "PHYSICIAN", specialty: "internal_medicine" }, clinicalInfo: "Synthetic: fatigue" });
    expect(issue.status(), await issue.text()).toBe(201);
    await page.goto("/lab/orders");
    const order = page.locator('[data-testid="lab-order"][data-status="ISSUED"]').first();
    await expect(order).toBeVisible();
    await expect(order).toContainText("TSH");
    await order.getByTestId("order-compare").click();
    await expect(page).toHaveURL(/\/lab\/compare\?orderId=/);
    await expect(page.getByTestId("compare-from-order")).toBeVisible();
    await expect(page.getByTestId("compare-lab").first()).toBeVisible();
    expect(sql(`SELECT count(*) FROM "LabBooking" WHERE "labOrderId" IS NOT NULL`).trim()).toBe("0");
  });

  test("external doctor order: the patient generates a code in the app, the outside doctor sends the order with it, the patient sees it", async ({ page }) => {
    await page.goto("/lab/orders");
    await expect(page.getByTestId("lab-order").first()).toBeVisible(); // the list has loaded
    ordersBefore = await page.getByTestId("lab-order").count();
    await page.getByTestId("claim-code").click();
    const code = (await page.getByTestId("claim-value").innerText()).trim();
    expect(code).toMatch(/^kxlc1\./);
    const bad = await signedPost(page, "ext_doc_1", "0123456789abcdef0123456789abcdef", "/api/v1/lab-orders/intake", { patientRef: "sub_someone", tests: [{ code: "CBC", nameEn: "CBC" }], prescriber: { id: "ext_1", name: "Dr Outside", licenceNo: "LIC-9", licenceVerified: true, profession: "PHYSICIAN" } });
    expect(bad.status()).toBe(400); // a raw account id is never accepted
    const extId = `lo_x_${Date.now()}`;
    const ok = await signedPost(page, "ext_doc_1", "0123456789abcdef0123456789abcdef", "/api/v1/lab-orders/intake", { patientRef: code, labOrderId: extId, facilityId: "ext_clinic_9", tests: [{ code: "CBC", nameEn: "Complete blood count" }], prescriber: { id: "ext_1", name: "Dr Outside", licenceNo: "LIC-9", licenceVerified: true, profession: "PHYSICIAN" } });
    expect(ok.status(), await ok.text()).toBe(201);
    await page.reload();
    await expect(page.getByTestId("lab-order")).toHaveCount(ordersBefore + 1); // the telemedicine order (issued earlier in this run) was already listed
    await expect(page.getByTestId("lab-order").filter({ hasText: extId })).toContainText("Dr Outside");
  });

  for (const lang of ["en", "ar"] as const) {
    for (const [name, size] of [["mobile", { width: 375, height: 812 }], ["desktop", { width: 1280, height: 900 }]] as const) {
      test(`screens ${lang} ${name}: right direction, no horizontal scroll, content visible`, async ({ page }) => {
        await setLang(page, lang);
        await page.setViewportSize(size);
        for (const [route, tid] of [["/lab", "lab-test"], ["/lab/compare?tests=CBC,TSH", "compare-lab"], ["/lab/orders", "lab-order"], ["/wallet", "wallet-item"]] as const) {
          await page.goto(route);
          await expect(page.getByTestId(tid).first(), `${route} ${lang} ${name}`).toBeVisible({ timeout: 20_000 });
          expect(await page.evaluate(() => document.documentElement.getAttribute("dir"))).toBe(lang === "ar" ? "rtl" : "ltr");
          expect(await noOverflow(page), `${route} overflow`).toBe(true);
        }
        await page.goto("/wallet");
        await page.getByTestId("wallet-open").first().click();
        await expect(page.getByTestId("results-table")).toBeVisible();
        expect(await noOverflow(page) || (await page.evaluate(() => !!document.querySelector("[data-testid=results-table].overflow-x-auto")))).toBe(true); // wide tables scroll inside their own box
      });
    }
  }

  test("a withdrawn report disappears from the values: the Lab revokes it and the wallet says so", async ({ page }) => {
    const id = paidBooking;
    const oid = bookingPartnerId(id);
    const sub = sql(`SELECT sub FROM "LabBooking" WHERE id='${id}'`).trim();
    await labEvent(page, "LabReportRevoked", { reportId: `rep_${id}`, orderId: oid, labId: "lab_1", patientRef: sub, reportVersion: 1, reasonCode: "WRONG_PATIENT", revokedAt: NOW() });
    await page.goto("/wallet");
    await expect(page.getByTestId("wallet-item").first()).toContainText(/withdrawn/i);
    await page.getByTestId("wallet-open").first().click();
    await expect(page.getByTestId("withdrawn-banner")).toBeVisible();
    await expect(page.getByTestId("result-row")).toHaveCount(0);
  });
});

test("flag OFF again (gates removed at runtime): screens hide, the API refuses, nothing is shown from before", async ({ page }) => {
  await setGates(false);
  for (const p of ["/api/v1/lab/compare?tests=CBC", "/api/v1/me/wallet/reports", "/api/v1/me/lab-orders"]) {
    const r = await page.request.get(`${API}${p}`, { headers: hdr(token) });
    expect([403, 404], p).toContain(r.status());
  }
  for (const route of ["/lab/compare", "/wallet", "/lab/orders", "/lab"]) {
    await page.goto(route);
    await expect(page.getByTestId("feature-unavailable").first(), route).toBeVisible();
  }
  await expect(page.getByTestId("wallet-item")).toHaveCount(0);
});
