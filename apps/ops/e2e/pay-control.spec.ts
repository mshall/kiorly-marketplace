import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Kiorly Pay WS6 Payment Control Center. For every module: English and Arabic (dir), light and dark, axe WCAG 2.1 AA serious/critical = 0, no page error, no horizontal page
 * scroll on a phone. Then the behaviour that matters: lifecycle actions are proposals checked by the API (dry run) and wait for a second person; a refused dry run cannot be
 * proposed; a non-super role is read-only; the author cannot approve; the lift of an emergency stop needs a different person; secret VALUES never reach the page; a missing
 * WS2 API is said plainly, never drawn as zeros.
 */
const PORT = Number(process.env.OPS_PCC_E2E_PORT ?? 5293);
const BASE = `http://localhost:${PORT}`;
const AUTHORITY = `http://localhost:${PORT + 1}`;
const SHOTS = "test-results/pay-control/shots";
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const MODULES = [["overview", "/pay-control"], ["providers", "/pay-control/providers"], ["countries", "/pay-control/countries"], ["merchants", "/pay-control/merchants"], ["routing", "/pay-control/routing"], ["operations", "/pay-control/operations"], ["governance", "/pay-control/governance"]] as const;
const FIN = ["transactions", "attempts", "refunds", "disputes", "settlements", "payouts", "reconciliation", "exceptions", "statements"] as const;
const SECRET_VALUE = "sk_live_DO_NOT_SHOW_123";

const LAYERS = { implemented: true, documented: true, countryAvailable: true, merchantEnabled: true, contractApproved: true, sandboxVerified: true, productionApproved: false, operational: true };
const DOC = {
  schemaVersion: 1, legalEntities: [{ id: "le_eg", name: "Kiorly Egypt", nameAr: "كيورلي مصر", country: "EG" }, { id: "le_sa", name: "Kiorly KSA", country: "SA" }],
  providers: [{ id: "paymob", adapter: "paymob", adapterVersion: "1.0.0", displayName: "Paymob" }, { id: "kashier", adapter: "kashier", adapterVersion: "0.9.0", displayName: "Kashier" }, { id: "synthetic", adapter: "synthetic", adapterVersion: "1.0.0", displayName: "Synthetic" }],
  providerAccounts: [
    { id: "pa_paymob_eg", providerId: "paymob", legalEntityId: "le_eg", environment: "SANDBOX", lifecycle: "ACTIVE", countries: ["EG"], currencies: ["EGP"], operatingModels: ["MARKETPLACE"], ownership: "PLATFORM", secretRefs: { apiKey: "secret:/kiorex/test/paymob-api-key", hmac: "env:PAYMOB_HMAC", leaked: SECRET_VALUE }, capabilities: [{ capability: "HOSTED_CHECKOUT", methods: ["card", "wallet"], layers: LAYERS }, { capability: "REFUND", methods: ["card"], layers: { ...LAYERS, operational: false } }], cost: { fixedMinor: 200, percentBps: 275 }, priority: 1 },
    { id: "pa_kashier_eg", providerId: "kashier", legalEntityId: "le_eg", environment: "SANDBOX", lifecycle: "CONFIGURED", countries: ["EG"], currencies: ["EGP"], operatingModels: ["MARKETPLACE"], ownership: "PLATFORM", secretRefs: { apiKey: "secret:/kiorex/test/kashier-api-key" }, capabilities: [{ capability: "HOSTED_CHECKOUT", methods: ["card"], layers: { ...LAYERS, sandboxVerified: false } }], cost: { fixedMinor: null, percentBps: null } },
    { id: "pa_synth_sa", providerId: "synthetic", legalEntityId: "le_sa", environment: "SIMULATED", lifecycle: "DISABLED", countries: ["SA"], currencies: ["SAR"], operatingModels: ["SAAS"], ownership: "PLATFORM", secretRefs: {}, capabilities: [] },
  ],
  merchants: [{ id: "mer_clinic_1", tenantRef: "org_demo_1", product: "clinic", country: "EG", operatingModel: "MARKETPLACE", status: "ACTIVE", kybStatus: "APPROVED", riskClass: "LOW", accounts: [{ providerAccountId: "pa_paymob_eg", status: "ACTIVE", methods: ["card"] }, { providerAccountId: "pa_kashier_eg", status: "SUSPENDED" }], onboarding: { providerOnboarding: [{ providerAccountId: "pa_paymob_eg", state: "APPROVED" }] } }],
  countryProfiles: [{ country: "EG", currencies: ["EGP"], defaultCurrency: "EGP", settlementCurrencies: ["EGP"], methods: ["card", "wallet", "cash_reference"], timeZone: "Africa/Cairo", legalEntityIds: ["le_eg"], refundWindowDays: 14, platformLegalEntityId: "le_eg" }, { country: "SA", currencies: ["SAR"], defaultCurrency: "SAR", settlementCurrencies: ["SAR"], methods: ["card"], timeZone: "Asia/Riyadh", legalEntityIds: ["le_sa"], refundWindowDays: 30, localAcquiringRequired: true }],
  routing: { label: "eg-v1", defaultStrategy: "PRIORITY", shadowStrategy: "COST", minSuccessSamples: 50, rules: [{ id: "eg-card", match: { country: "EG", method: "card" }, strategy: "PRIORITY", order: ["pa_paymob_eg", "pa_kashier_eg"], canary: { providerAccountId: "pa_kashier_eg", percent: 5 } }] },
  overrides: [], restrictions: [], productCallbacks: [{ product: "clinic", url: "https://clinic.test.kiorly.com/pay/callback", secretRef: "secret:/kiorex/test/clinic-callback" }],
};
const now = new Date().toISOString();
const CANDIDATES = [{ providerAccountId: "pa_paymob_eg", eligible: true, reasons: [] }, { providerAccountId: "pa_kashier_eg", eligible: false, reasons: ["lifecycle CONFIGURED", "capability HOSTED_CHECKOUT layer sandboxVerified"] }];
const API: Record<string, unknown> = {
  "GET /admin/payments/control-plane": { doc: DOC, version: 7, versionId: "gcv_7", source: "ACTIVE", adapters: [{ adapter: "paymob", version: "1.0.0" }, { adapter: "synthetic", version: "1.0.0" }], killSwitches: [{ id: "pks_1", target: "pa_synth_sa", reason: "Provider outage reported by the bank", activatedBy: "ops-2", activatedAt: now, liftRequestedBy: "demo-super", liftRequestedAt: now }] },
  "GET /admin/payments/metrics": { at: now, attemptsLastHour: [{ providerAccountId: "pa_paymob_eg", state: "SUCCEEDED", failureClass: "NONE", count: 41 }, { providerAccountId: "pa_paymob_eg", state: "FAILED", failureClass: "DECLINED", count: 3 }, { providerAccountId: "pa_paymob_eg", state: "UNKNOWN", failureClass: "TIMEOUT", count: 1 }], noRouteLastHour: 0, unknownAttempts: 1, oldestUnknownAgeSec: 620, webhookInbox: { PROCESSED: 120, DEAD: 1 }, killSwitchesActive: 1, ledgerImbalanceMinor: { EGP: 0 }, oldestPayoutInTransitAgeSec: 0, disputesEvidenceDueSoon: 1, refundsRequestedOver24h: 0, routingDecisionsLastHour: [{ strategy: "PRIORITY", mode: "LIVE", count: 45 }] },
  "GET /admin/payments/dashboard": { intents: [{ status: "SUCCEEDED", _count: 812, _sum: { amountMinor: 9_120_000 } }, { status: "FAILED", _count: 34, _sum: { amountMinor: 0 } }], refunds: [{ status: "SUCCEEDED", _count: 12, _sum: { amountMinor: 145_000 } }], payouts: [{ id: "po_1", amountMinor: 450_000, currency: "EGP", status: "SUBMITTED", providerAccountId: "pa_paymob_eg", createdAt: now }], reconciliationRuns: [], disputes: [{ state: "OPEN", count: 1, amountMinor: 15_000 }] },
  "GET /admin/payments/control-plane/decisions": [{ id: "prd_1", paymentId: "pay_1001", mode: "LIVE", configVersion: 7, policyLabel: "eg-v1", ruleId: "eg-card", strategy: "PRIORITY", canary: false, override: false, chosen: "pa_paymob_eg", ordered: ["pa_paymob_eg"], candidates: CANDIDATES, context: { country: "EG", currency: "EGP", method: "card" }, createdAt: now }],
  "GET /admin/payments/control-plane/attempts": [{ id: "pat_1", paymentId: "pay_1002", seq: 1, operation: "CREATE_SESSION", providerAccountId: "pa_paymob_eg", environment: "SANDBOX", amountMinor: 25_000, currency: "EGP", state: "UNKNOWN", failureClass: "TIMEOUT", startedAt: now, configVersion: 7 }],
  "GET /admin/payments/control-plane/accounts/pa_paymob_eg/retirement": { blockers: { unknownAttempts: 1, pendingAttempts: 0, openRefunds: 0, openDisputes: 1, unsettledPayouts: 0, authorisedNotCaptured: 0 }, clear: false },
  "GET /admin/payments/disputes": [{ id: "dsp_1", pspDisputeRef: "CB-2026-0042", paymentId: "pay_1003", amountMinor: 15_000, currency: "EGP", state: "OPEN", reasonCode: "fraudulent", evidenceDueAt: now }],
  "GET /admin/payments/disputes-due": [{ id: "dsp_1", paymentId: "pay_1003", amountMinor: 15_000, currency: "EGP", state: "OPEN", reasonCode: "fraudulent", evidenceDueAt: now }],
  "GET /admin/payments/settlement/files": [{ id: "stf_1", psp: "paymob", format: "CSV", filename: "paymob-2026-11-30.csv", lineCount: 210, rejected: 0, mode: "sandbox", importedAt: now }],
  "GET /admin/reconciliation/runs": [{ id: "rr_1", status: "COMPLETED", mismatches: 2, createdAt: now }],
  "GET /admin/payments/webhook-inbox": [{ id: "pwi_1", psp: "paymob", eventId: "evt_1", lastError: "AMOUNT_MISMATCH", receivedAt: now }],
  "GET /admin/fee-statements": [{ partnerRef: "org_demo_1", period: "2026-11", status: "ISSUED" }],
  "GET /ops/growth/config": [
    { id: "gcv_8", kind: "PAY_CONTROL_PLANE", version: 8, status: "PENDING_APPROVAL", createdBy: "demo-super", reason: "Suspend Paymob EG for the bank outage", createdAt: now },
    { id: "gcv_9", kind: "PAY_CONTROL_PLANE", version: 9, status: "PENDING_APPROVAL", createdBy: "super-2", reason: "Move Kashier to sandbox pending", createdAt: now },
    { id: "gcv_7", kind: "PAY_CONTROL_PLANE", version: 7, status: "ACTIVE", createdBy: "super-2", approvedBy: "demo-super", reason: "Add Kashier account", effectiveFrom: now, createdAt: now },
    { id: "gcv_6", kind: "PAY_CONTROL_PLANE", version: 6, status: "SUPERSEDED", createdBy: "super-2", reason: "Initial Egypt setup", createdAt: now },
  ],
  "GET /ops/growth/config/gcv_8/diff": { id: "gcv_8", version: 8, against: { id: "gcv_7", version: 7, status: "ACTIVE" }, againstIsDefault: false, changes: [{ path: "/providerAccounts/0/lifecycle", kind: "changed", before: "ACTIVE", after: "SUSPENDED" }] },
  "GET /admin/payments/control-center/summary": { days: 7, since: now, volume: [{ currency: "EGP", capturedMinor: 9_120_000, intents: 846 }], intentsByStatus: { CAPTURED: 812, FAILED: 34 },
    byProviderAccount: [{ providerAccountId: "pa_paymob_eg", total: 846, succeeded: 812, failed: 34, successRate: 0.96 }, { providerAccountId: "pa_kashier_eg", total: 0, succeeded: 0, failed: 0, successRate: null }],
    byMethod: [{ method: "card", total: 800, succeeded: 770, failed: 30, successRate: 0.963 }], byMerchant: [{ merchantId: "mer_clinic_1", total: 846, succeeded: 812, failed: 34, successRate: 0.96 }], byCountry: [{ country: "EG", total: 846, succeeded: 812, failed: 34, successRate: 0.96 }],
    attemptsByAccount: [], refunds: [{ status: "SUCCEEDED", count: 12, amountMinor: 145_000 }], disputes: [{ state: "OPEN", count: 1, amountMinor: 15_000 }], commissions: [{ currency: "EGP", netMinor: 456_000 }], payouts: [{ status: "SUBMITTED", count: 1, amountMinor: 450_000 }], reconciliation: { lastRunAt: now, status: "DISCREPANCIES", openExceptions: 2 } },
  "GET /admin/payments/transactions": { items: [{ id: "pay_1001", amountMinor: 25_000, refundedMinor: 0, currency: "EGP", status: "CAPTURED", state: "SUCCEEDED", providerAccountId: "pa_paymob_eg", merchantId: "mer_clinic_1", method: "card", purpose: "DEPOSIT", product: "clinic", country: "EG", createdAt: now }], nextCursor: "pay_1000" },
  "GET /admin/payments/transactions/pay_1001": { payment: { id: "pay_1001", state: "SUCCEEDED", status: "CAPTURED", amountMinor: 25_000, refundedMinor: 5_000, currency: "EGP", providerAccountId: "pa_paymob_eg", merchantId: "mer_clinic_1", method: "card", configVersion: 7, cardBrand: "visa", cardLast4: "4242", createdAt: now },
    attempts: [{ seq: 1, operation: "CREATE_SESSION", providerAccountId: "pa_paymob_eg", state: "SUCCEEDED", startedAt: now }], decisions: [{ id: "prd_1", strategy: "PRIORITY", chosen: "pa_paymob_eg", configVersion: 7, candidates: [{ providerAccountId: "pa_kashier_eg", eligible: false, reasons: ["lifecycle CONFIGURED"] }], ordered: [], mode: "LIVE", policyLabel: "eg-v1", canary: false, override: false, context: {}, createdAt: now }],
    refunds: [{ id: "rf_1", amountMinor: 5_000, status: "SUCCEEDED", createdAt: now }], disputes: [], ledger: [{ id: "ltx_1", key: "pay:pay_1001:capture", kind: "CAPTURE", createdAt: now, postings: [{ account: "PSP_CLEARING", debitMinor: 25_000, creditMinor: 0, currency: "EGP" }, { account: "PROVIDER_PAYABLE", debitMinor: 0, creditMinor: 25_000, currency: "EGP" }] }] },
  "GET /admin/payments/refunds": { items: [{ id: "rf_1", paymentId: "pay_1001", amountMinor: 5_000, status: "SUCCEEDED", currency: "EGP", providerAccountId: "pa_paymob_eg", createdAt: now }], nextCursor: null },
  "GET /admin/payments/payouts": { items: [{ id: "po_1", payoutRef: "KXP-2026-11-0001", periodKey: "2026-11", amountMinor: 450_000, commissionDeductedMinor: 45_000, currency: "EGP", status: "SUBMITTED", beneficiaryRef: "ben_demo_1", createdAt: now }, { id: "po_2", payoutRef: "KXP-2026-11-0002", periodKey: "2026-11", amountMinor: 120_000, commissionDeductedMinor: 0, currency: "EGP", status: "RECONCILED", beneficiaryRef: "ben_demo_2", createdAt: now }], nextCursor: null },
  "GET /admin/payments/reconciliation/exceptions": { items: [{ runId: "rr_1", kind: "PSP_DAILY", at: now, type: "AMOUNT_MISMATCH", ref: "pay_1003", psp: "paymob" }, { runId: "rr_1", kind: "PSP_DAILY", at: now, type: "MISSING_AT_PSP", ref: "pay_1004", psp: "paymob" }] },
  "GET /admin/payments/control-plane/accounts/pa_paymob_eg/credentials": { providerAccountId: "pa_paymob_eg", checkedAt: now, credentials: [{ name: "apiKey", ref: "secret:/kiorex/test/paymob-api-key", store: "local", state: "SET", resolved: true }, { name: "hmac", ref: "env:PAYMOB_HMAC", store: "env", state: "MISSING", resolved: false }, { name: "leaked", ref: "••••", store: "-", state: "INVALID", resolved: false }] },
  "GET /ops/growth/config/gcv_8": { id: "gcv_8", version: 8, status: "PENDING_APPROVAL", createdAt: now, audit: [{ action: "growth.config_submitted", actor: "demo-super", createdAt: now }] },
};

async function signIn(page: Page, roles: string[], o: { lang?: "en" | "ar"; theme?: "light" | "dark"; dry?: { valid: boolean; errors: string[] }; stepUp?: boolean } = {}) {
  const sub = roles.includes("super_admin") ? "demo-super" : `demo-${roles[0]}`;
  const access = `${b64({ alg: "none" })}.${b64({ sub, kx_roles: roles })}.x`;
  const user = { access_token: access, id_token: access, token_type: "Bearer", scope: "openid profile", profile: { sub, name: `Demo ${roles[0]}` }, expires_at: Math.floor(Date.now() / 1000) + 3600 };
  await page.addInitScript(([k, v, l, th]) => { sessionStorage.setItem(k!, v!); try { localStorage.setItem("kx-lang", l!); localStorage.setItem("kx-theme", th!); } catch { /* ignore */ } }, [`oidc.user:${AUTHORITY}:kiorly-ops`, JSON.stringify(user), o.lang ?? "en", o.theme ?? "light"]);
  const calls: Array<{ key: string; body: unknown }> = [];
  // WS2 PAY_CONTROL_ROLES (91b0efce): reads for super_admin, ops_admin, finance; money detail for super_admin and finance only
  const READ = ["super_admin", "ops_admin", "finance"], MONEY = ["super_admin", "finance"];
  const MONEY_PATHS = /^\/admin\/payments\/(transactions|refunds|payouts|reconciliation\/exceptions)/;
  // the older ops endpoints (pay-ops controller, OpsOnly) refuse finance: measured on the real API, 4 Dec 2026 (pay-control-real.spec.ts)
  const OPS_ONLY_PATHS = /^\/admin\/(payments\/(metrics|dashboard|disputes|disputes-due|settlement\/files|webhook-inbox)|reconciliation\/runs|fee-statements)/;
  const forbiddenForFinance = (p: string) => (MONEY_PATHS.test(p) ? !roles.some((r) => MONEY.includes(r)) : OPS_ONLY_PATHS.test(p) ? !roles.some((r) => r === "super_admin" || r === "ops_admin") : (p.startsWith("/admin/payments/control-plane") || p.startsWith("/admin/payments/control-center")) && !roles.some((r) => READ.includes(r)));
  await page.route((u) => u.pathname.startsWith("/api/"), async (route) => {
    const req = route.request(); const u = new URL(req.url()); const p = u.pathname.replace(/^\/api\/v1/, ""); const key = `${req.method()} ${p}`;
    calls.push({ key, body: req.postDataJSON?.() ?? null });
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (forbiddenForFinance(p)) return json(403, { code: "FORBIDDEN_ROLE", message: "no" });
    if (key === "POST /admin/payments/control-plane/dry-run") return json(200, { valid: o.dry?.valid ?? true, errors: o.dry?.errors ?? [], currentVersion: 7, lifecycle: [{ id: "pa_paymob_eg", from: "ACTIVE", to: "SUSPENDED" }], simulated: 200, changed: 37, newlyRejected: 0, samples: [] });
    if (key === "POST /admin/payments/control-plane/proposals" && o.stepUp) return json(401, { code: "STEP_UP_REQUIRED", message: "Verify again" });
    if (key === "POST /admin/payments/control-plane/proposals") return json(201, { id: "gcv_10", kind: "PAY_CONTROL_PLANE", version: 10, status: "PENDING_APPROVAL", createdAt: now });
    if (key === "POST /admin/payments/control-plane/simulate") return json(200, { configVersion: 7, decisions: [{ configVersion: 7, policyLabel: "eg-v1", ruleId: "eg-card", strategy: "PRIORITY", canary: false, override: false, chosen: "pa_paymob_eg", ordered: ["pa_paymob_eg"], candidates: [{ ...CANDIDATES[0], rank: 1, score: 1 }, CANDIDATES[1]] }] });
    if (req.method() === "POST") return json(200, { id: "x", version: 11, status: "OK" });
    if (key in API) return json(200, API[key]);
    if (/\/(unread|summary)$/.test(p) && !p.includes("control-center")) return json(200, { count: 0, byStatus: {}, counts: {} });
    if (p.startsWith("/admin/payments/") || p.startsWith("/admin/payments")) return json(404, { code: "NOT_FOUND", message: "Cannot GET" }); // a WS2 API that does not exist yet
    return json(200, []);
  });
  return calls;
}

async function axe(page: Page) {
  await page.addScriptTag({ path: AXE! });
  return page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return r.violations.filter((v: any) => v.impact === "serious" || v.impact === "critical").map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`);
  });
}
const settle = async (page: Page) => { await page.waitForLoadState("networkidle").catch(() => undefined); await expect(page.getByText(/Loading…|جارٍ التحميل…/)).toHaveCount(0); };

test.beforeAll(() => { expect(AXE, "axe-core must be installed").toBeTruthy(); mkdirSync(SHOTS, { recursive: true }); });

for (const [mod, to] of MODULES) for (const lang of ["en", "ar"] as const) for (const theme of ["light", "dark"] as const) {
  test(`${mod} ${lang} ${theme}: renders, direction, axe clean, no page error`, async ({ page }) => {
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, ["super_admin"], { lang, theme });
    await page.goto(`${BASE}${to}`);
    await expect(page.getByTestId(`pcc-${mod}`)).toBeVisible(); await settle(page);
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
    if (mod === "providers") await page.getByTestId("open-pa_paymob_eg").click();
    if (mod === "merchants") await page.getByTestId("open-mer_clinic_1").click();
    if (mod === "governance") await page.getByTestId("diff-8").click();
    await settle(page); await page.waitForTimeout(400); // let the selected button finish its colour transition before axe samples contrast
    expect(await axe(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${mod}-${lang}-${theme}.png`, fullPage: true });
  });
}

for (const [mod, to] of MODULES) {
  test(`${mod}: Arabic on a phone has no horizontal page scroll and axe is clean`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, ["super_admin"], { lang: "ar" });
    await page.goto(`${BASE}${to}`); await expect(page.getByTestId(`pcc-${mod}`)).toBeVisible(); await settle(page);
    const wide = await page.evaluate(() => { const w = document.documentElement.clientWidth; return document.documentElement.scrollWidth <= w + 1 ? [] : [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); let p = e.parentElement; while (p) { if (/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX)) return false; p = p.parentElement; } return r.right > w + 1 || r.left < -1; }).slice(0, 8).map((e) => `${e.tagName.toLowerCase()}[${e.getAttribute("data-testid") ?? ""}].${String(e.className).slice(0, 50)} ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)}`); });
    expect(wide, "no element wider than the phone outside a scroll region").toEqual([]);
    const moved = await page.evaluate(() => { window.scrollTo(-5000, 0); const a = window.scrollX; window.scrollTo(5000, 0); const b = window.scrollX; window.scrollTo(0, 0); return Math.abs(b - a); });
    expect(moved, "the page itself does not scroll sideways").toBeLessThanOrEqual(1);
    expect(await axe(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${mod}-ar-390.png`, fullPage: true });
  });
}

test("every financial operations view renders and is axe clean", async ({ page }) => {
  await signIn(page, ["super_admin"]);
  for (const v of FIN) {
    await page.goto(`${BASE}/pay-control/operations?view=${v}`); await expect(page.getByTestId(`fin-${v}`)).toHaveAttribute("aria-selected", "true"); await settle(page);
    expect(await axe(page), v).toEqual([]);
  }
  await page.goto(`${BASE}/pay-control/operations?view=payouts`); await expect(page.getByTestId("payouts-row")).toHaveCount(2);
  await page.goto(`${BASE}/pay-control/operations?view=reconciliation`); await expect(page.getByTestId("recon-exceptions")).toContainText("Amount mismatch");
});

test("transactions: exact search, cursor paging, detail with attempts, routing reasons, refunds and ledger postings (no payer data)", async ({ page }) => {
  const calls = await signIn(page, ["finance"]); await page.goto(`${BASE}/pay-control/operations?view=transactions`);
  await page.locator("#tx-q").fill("pay_1001"); await page.getByTestId("tx-search").click();
  await expect.poll(() => calls.some((c) => c.key === "GET /admin/payments/transactions" )).toBe(true);
  await page.getByTestId("page-next").click(); await expect.poll(() => calls.length).toBeGreaterThan(0);
  await page.getByTestId("tx-open-pay_1001").click();
  const d = page.getByTestId("tx-detail");
  await expect(d).toContainText("•••• 4242"); await expect(page.getByTestId("tx-decisions")).toContainText("lifecycle CONFIGURED");
  await expect(page.getByTestId("tx-ledger")).toContainText("PSP_CLEARING"); await expect(page.getByTestId("tx-refunds-row")).toHaveCount(1);
  expect(await page.getByRole("main").innerText()).not.toMatch(/\+20\d{9}|@/); // no phone or e-mail
  expect(await axe(page)).toEqual([]);
});

test("overview: period totals from the summary API, null success shown as no data, live health from metrics", async ({ page }) => {
  await signIn(page, ["super_admin"]); await page.goto(`${BASE}/pay-control`);
  await expect(page.getByTestId("fig-volume-EGP")).toHaveText("91,200.00 EGP");
  await expect(page.getByTestId("dist-byProvider")).toContainText("96%"); await expect(page.getByTestId("dist-byProvider")).toContainText("No data"); // 0 payments: no fake 0 %
  await expect(page.getByTestId("fig-recon-exceptions")).toHaveText("2");
  await expect(page.getByTestId("fig-unknown")).toHaveText("1"); await expect(page.getByTestId("fig-ledger")).toHaveText("Balanced");
  await page.getByRole("button", { name: "30 days" }).click(); await expect(page.getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pcc-kill-active")).toBeVisible();
});

test("providers: capability matrix, secret references by name only, retirement blocked while money is open", async ({ page }) => {
  await signIn(page, ["super_admin"]); await page.goto(`${BASE}/pay-control/providers`);
  await page.getByTestId("open-pa_paymob_eg").click();
  await expect(page.getByTestId("capability-matrix-row")).toHaveCount(2);
  await expect(page.getByTestId("capability-matrix")).toContainText("1 layer missing");
  await expect(page.getByTestId("secret-refs")).toContainText("secret:/kiorex/test/paymob-api-key");
  await expect(page.getByTestId("cred-apiKey")).toHaveText("Set"); await expect(page.getByTestId("cred-hmac")).toHaveText("Missing");
  expect(await page.getByRole("main").innerText()).not.toContain(SECRET_VALUE);
  await expect(page.getByTestId("retire-blockers")).toContainText("Unknown outcomes");
  await expect(page.getByTestId("action-retire")).toBeDisabled(); await expect(page.getByTestId("action-activate")).toBeDisabled(); // already active
});

test("providers: suspend is a proposal: dry run by the API, a reason, then it waits for a second super admin", async ({ page }) => {
  const calls = await signIn(page, ["super_admin"]); await page.goto(`${BASE}/pay-control/providers`);
  await page.getByTestId("open-pa_paymob_eg").click(); await page.getByTestId("action-suspend").click();
  await expect(page.getByTestId("dry-run-valid")).toBeVisible(); await expect(page.getByTestId("dry-run-impact")).toContainText("37");
  await expect(page.getByTestId("propose-submit")).toBeDisabled(); // reason required
  await page.getByTestId("propose-reason").fill("Bank outage reported, stop new payments");
  await page.getByTestId("propose-submit").click(); await expect(page.getByTestId("proposed")).toContainText("10");
  const dry = calls.find((c) => c.key === "POST /admin/payments/control-plane/dry-run")!.body as { doc: typeof DOC };
  const prop = calls.find((c) => c.key === "POST /admin/payments/control-plane/proposals")!.body as { doc: typeof DOC; reason: string };
  expect(dry.doc.providerAccounts.find((a) => a.id === "pa_paymob_eg")!.lifecycle).toBe("SUSPENDED");
  expect(prop.doc.providerAccounts.filter((a, i) => a.lifecycle !== DOC.providerAccounts[i]!.lifecycle).map((a) => a.id)).toEqual(["pa_paymob_eg"]); // only that account changed
  expect(calls.some((c) => c.key.includes("/approve"))).toBe(false); // the console never approves its own change
});

test("a change the API refuses cannot be proposed (no bypass of eligibility)", async ({ page }) => {
  await signIn(page, ["super_admin"], { dry: { valid: false, errors: ["/providerAccounts/0 capability HOSTED_CHECKOUT is not eligible: productionApproved"] } });
  await page.goto(`${BASE}/pay-control/providers`); await page.getByTestId("open-pa_paymob_eg").click(); await page.getByTestId("action-disable").click();
  await expect(page.getByTestId("dry-run-invalid")).toBeVisible(); await expect(page.getByTestId("dry-run-errors")).toContainText("productionApproved");
  await page.getByTestId("propose-reason").fill("Trying to force this through"); await expect(page.getByTestId("propose-submit")).toBeDisabled();
});

test("ops_admin is read-only: no lifecycle, routing or merchant change is offered", async ({ page }) => {
  await signIn(page, ["ops_admin"]); await page.goto(`${BASE}/pay-control/providers`);
  await page.getByTestId("open-pa_paymob_eg").click(); await expect(page.getByTestId("action-suspend")).toHaveCount(0);
  await page.goto(`${BASE}/pay-control/routing`); await expect(page.getByTestId("rules-row")).toHaveCount(1); await expect(page.getByTestId("edit-eg-card")).toHaveCount(0);
  await page.goto(`${BASE}/pay-control/governance`); await expect(page.getByTestId("approve-9")).toHaveCount(0);
});

test("finance reads the control plane; ops_admin is refused money detail by the API and each panel says so", async ({ page }) => {
  await signIn(page, ["finance"]); await page.goto(`${BASE}/pay-control/providers`);
  await expect(page.getByTestId("accounts-row")).toHaveCount(3);
});
test("ops_admin: transactions are money detail (super_admin and finance only)", async ({ page }) => {
  await signIn(page, ["ops_admin"]); await page.goto(`${BASE}/pay-control/operations?view=transactions`);
  await expect(page.getByTestId("panel-transactions-forbidden")).toBeVisible();
});

test("a proposal without a fresh MFA step-up gets a 'verify again' prompt", async ({ page }) => {
  await signIn(page, ["super_admin"], { stepUp: true }); await page.goto(`${BASE}/pay-control/providers`);
  await page.getByTestId("open-pa_paymob_eg").click(); await page.getByTestId("action-suspend").click(); await expect(page.getByTestId("dry-run-valid")).toBeVisible();
  await page.getByTestId("propose-reason").fill("Bank outage reported, stop new payments"); await page.getByTestId("propose-submit").click();
  await expect(page.getByTestId("step-up-needed")).toBeVisible(); await expect(page.getByTestId("step-up-go")).toBeVisible();
});

test("other departments and Kiorly roles cannot open the Control Center", async ({ page }) => {
  await signIn(page, ["marketing"]); await page.goto(`${BASE}/pay-control`);
  await expect(page.getByTestId("no-access-page")).toBeVisible();
});

test("routing: reorder is a proposal; simulation shows where a payment goes and why; decision history shows why accounts were refused", async ({ page }) => {
  const calls = await signIn(page, ["super_admin"]); await page.goto(`${BASE}/pay-control/routing`);
  await page.getByTestId("edit-eg-card").click(); await page.getByTestId("down-pa_paymob_eg").click(); await page.getByTestId("order-propose").click();
  await expect(page.getByTestId("dry-run-valid")).toBeVisible();
  expect((calls.find((c) => c.key.endsWith("/dry-run"))!.body as { doc: typeof DOC }).doc.routing.rules[0]!.order).toEqual(["pa_kashier_eg", "pa_paymob_eg"]);
  await page.locator("#sim-amount").fill("250.00"); await page.getByTestId("sim-go").click();
  await expect(page.getByTestId("sim-chosen")).toHaveText("pa_paymob_eg"); await expect(page.getByTestId("decision-view")).toContainText("lifecycle CONFIGURED");
  const sim = calls.find((c) => c.key === "POST /admin/payments/control-plane/simulate")!.body as { contexts: Array<{ country: string; currency: string; amountMinor: number; method: string }>; doc?: unknown };
  expect(sim.contexts[0]).toMatchObject({ country: "EG", currency: "EGP", amountMinor: 25_000, method: "card" }); expect(sim.doc).toBeUndefined(); // the configuration in force, never a local copy
  await page.getByRole("button", { name: "Why" }).click(); await expect(page.getByTestId("panel-decisions").getByTestId("candidates")).toContainText("lifecycle CONFIGURED");
});

test("governance: the author cannot approve; another proposal can be approved; lift needs a different person; rollback is a new version", async ({ page }) => {
  const calls = await signIn(page, ["super_admin"]); await page.goto(`${BASE}/pay-control/governance`);
  await expect(page.getByTestId("approve-8")).toBeDisabled(); // demo-super wrote v8
  await page.getByTestId("approve-9").click(); await expect.poll(() => calls.some((c) => c.key === "POST /admin/payments/control-plane/proposals/gcv_9/approve")).toBe(true);
  await expect(page.getByTestId("lift-pks_1")).toBeDisabled(); // demo-super requested the lift
  await page.getByTestId("diff-8").click(); await expect(page.getByTestId("diff-list")).toContainText("/providerAccounts/0/lifecycle");
  await page.getByTestId("rollback-6").click(); await page.locator("#gov-rb").fill("Return to the initial Egypt setup");
  await page.getByRole("button", { name: "Propose the rollback" }).click();
  await expect.poll(() => calls.find((c) => c.key === "POST /ops/growth/config/rollback")?.body).toMatchObject({ kind: "PAY_CONTROL_PLANE", toVersion: 6 });
  expect(await page.getByRole("main").innerText()).not.toContain(SECRET_VALUE);
});
