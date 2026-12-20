import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { SignJWT, importJWK, type JWK } from "jose";

/**
 * Kiorly Pay WS6 Payment Control Center on the REAL stack: the kiorex-platform API on a private Postgres seeded with pay-core's WS2 fixtures (seed.cts), no
 * /api stubs. Every request the console makes is answered, authorised and validated by the API itself. Covered: every module in English and Arabic, light
 * and dark, axe WCAG 2.1 AA (serious and critical must be zero), no page error, no failed API call; lists and transaction detail with seeded payments;
 * routing simulation by the API; a lifecycle change proposed by one super admin and approved by another (maker-checker); an emergency stop whose lift
 * needs a different person and a fresh step-up; credential status by name and state, never a value; the API's role rules.
 */
const STATE = path.resolve(process.cwd(), "test-results/pay-control-real/.state/issuer-key.json");
const SHOTS = "test-results/pay-control-real/shots";
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
const SECRET_VALUE = "synthetic-value-never-shown"; // the value behind env:KX_PCC_SYNTH_KEY in the API process (stack.mjs)
const MODULES = [["overview", "/pay-control"], ["providers", "/pay-control/providers"], ["countries", "/pay-control/countries"], ["merchants", "/pay-control/merchants"], ["routing", "/pay-control/routing"], ["operations", "/pay-control/operations"], ["governance", "/pay-control/governance"]] as const;
const FIN = ["transactions", "attempts", "refunds", "disputes", "settlements", "payouts", "reconciliation", "exceptions", "statements"] as const;
const stack = () => JSON.parse(readFileSync(STATE, "utf8")) as { privateJwk: JWK; issuer: string; api: string };

async function token(sub: string, roles: string[], stepUp: boolean) {
  const s = stack(); const key = await importJWK(s.privateJwk, "RS256");
  return new SignJWT({ kx_roles: roles, name: sub, ...(stepUp ? { acr: "urn:kiorex:acr:mfa", amr: ["otp"], auth_time: Math.floor(Date.now() / 1000) } : {}) })
    .setProtectedHeader({ alg: "RS256", kid: "pcc-real" }).setIssuer(s.issuer).setAudience("kiorly-api").setSubject(sub).setIssuedAt().setExpirationTime("1h").sign(key);
}
type Who = { sub: string; roles: string[]; stepUp?: boolean; lang?: "en" | "ar"; theme?: "light" | "dark" };
/** A signed-in console page: a real token from the stack's issuer, where oidc-client-ts keeps the user. Records API failures and page errors. */
async function signIn(page: Page, w: Who) {
  const s = stack(); const access = await token(w.sub, w.roles, w.stepUp ?? false);
  const user = { access_token: access, id_token: access, token_type: "Bearer", scope: "openid profile", profile: { sub: w.sub, name: w.sub, kx_roles: w.roles }, expires_at: Math.floor(Date.now() / 1000) + 3600 };
  await page.addInitScript(([k, v, l, th]) => { sessionStorage.setItem(k!, v!); try { localStorage.setItem("kx-lang", l!); localStorage.setItem("kx-theme", th!); } catch { /* ignore */ } }, [`oidc.user:${s.issuer}:kiorly-ops`, JSON.stringify(user), w.lang ?? "en", w.theme ?? "light"]);
  const errors: string[] = []; const failed: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => { if (r.url().includes("/api/v1/") && r.status() >= 500) failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  return { errors, failed };
}
async function as(browser: Browser, w: Who) { const ctx = await browser.newContext(); const page = await ctx.newPage(); const log = await signIn(page, w); return { page, log, close: () => ctx.close() }; }
async function api(method: string, p: string, w: Who, body?: unknown) {
  const r = await fetch(`${stack().api}/api/v1${p}`, { method, headers: { authorization: `Bearer ${await token(w.sub, w.roles, w.stepUp ?? false)}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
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
const settle = async (page: Page) => { await page.waitForLoadState("networkidle").catch(() => undefined); await expect(page.getByText(/Loading…|جارٍ التحميل…/)).toHaveCount(0); await page.waitForTimeout(400); };

const SUPER: Who = { sub: "pcc_ui_super", roles: ["super_admin"] };
const FINANCE: Who = { sub: "pcc_ui_finance", roles: ["finance"] };
const OPS: Who = { sub: "pcc_ui_ops", roles: ["ops_admin"] };

// Under playwright.paycontrol-real.config.ts a missing stack is a failure; under the general e2e config (no private stack) the file is skipped.
test.skip(!existsSync(STATE) && process.env.PCC_REAL_REQUIRED !== "1", "needs the private stack (e2e/pay-control-real/stack.mjs up)");
test.beforeAll(() => { expect(AXE, "axe-core must be installed").toBeTruthy(); expect(existsSync(STATE), "start the stack first: e2e/pay-control-real/stack.mjs up, then seed.cts").toBe(true); mkdirSync(SHOTS, { recursive: true }); });

// ── every module, real data, EN/AR, light/dark, axe ──
const REAL: Record<string, (p: Page) => Promise<void>> = {
  overview: async (p) => { await expect(p.getByTestId("fig-volume-EGP")).toBeVisible(); await expect(p.getByTestId("dist-byProvider")).toContainText("acct_synth_eg"); await expect(p.getByTestId("fig-recon-exceptions")).toBeVisible(); },
  providers: async (p) => { await expect(p.getByTestId("accounts")).toContainText("acct_paymob_eg"); await expect(p.getByTestId("accounts")).toContainText("acct_synth_eg"); await p.getByTestId("open-acct_synth_eg").click(); await expect(p.getByTestId("capability-matrix")).toContainText("HOSTED_CHECKOUT"); },
  countries: async (p) => { await expect(p.getByTestId("countries")).toContainText("EG"); },
  merchants: async (p) => { await expect(p.getByTestId("merchants")).toContainText("m_org1"); await p.getByTestId("open-m_org1").click(); await expect(p.getByTestId("merchant-links")).toContainText("acct_synth_eg"); },
  routing: async (p) => { await expect(p.getByTestId("rules")).toContainText("synth_first"); },
  operations: async (p) => { await expect(p.getByTestId("tx")).toContainText("acct_synth_eg"); },
  governance: async (p) => { await expect(p.getByTestId("versions")).toContainText("WS6 real-stack seed"); },
};
for (const [mod, to] of MODULES) for (const lang of ["en", "ar"] as const) for (const theme of ["light", "dark"] as const) {
  test(`${mod} ${lang} ${theme}: real API data, direction, axe clean, no page error or failed API call`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const log = await signIn(page, { ...SUPER, lang, theme });
    await page.goto(to); await expect(page.getByTestId(`pcc-${mod}`)).toBeVisible(); await settle(page);
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    await REAL[mod]!(page); await settle(page);
    expect(await axe(page)).toEqual([]);
    expect(log.errors).toEqual([]); expect(log.failed).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${mod}-${lang}-${theme}.png`, fullPage: true });
  });
}
for (const [mod, to] of MODULES) {
  test(`${mod}: Arabic on a phone with real data has no sideways page scroll and axe is clean`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, { ...SUPER, lang: "ar" });
    await page.goto(to); await expect(page.getByTestId(`pcc-${mod}`)).toBeVisible(); await settle(page);
    const moved = await page.evaluate(() => { window.scrollTo(-5000, 0); const a = window.scrollX; window.scrollTo(5000, 0); const b = window.scrollX; window.scrollTo(0, 0); return Math.abs(b - a); });
    expect(moved, "the page itself does not scroll sideways").toBeLessThanOrEqual(1);
    expect(await axe(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${mod}-ar-390.png`, fullPage: true });
  });
}

// ── financial operations: every list on real rows ──
// The API's role matrix as measured on this stack: money detail (transactions, refunds, payouts, reconciliation exceptions) for super_admin and finance; the
// older ops endpoints (disputes, settlement files, reconciliation runs, webhook inbox, fee statements, metrics) for super_admin and ops_admin.
const PANEL: Record<(typeof FIN)[number], string> = { transactions: "transactions", attempts: "attempts", refunds: "refunds", disputes: "disputes", settlements: "settlements", payouts: "payouts", reconciliation: "recon-runs", exceptions: "exceptions", statements: "statements" };
const REFUSED: Record<string, readonly string[]> = { finance: ["disputes", "settlements", "reconciliation", "exceptions", "statements"], ops_admin: ["transactions", "refunds", "payouts"], super_admin: [] };
for (const who of [SUPER, FINANCE, OPS]) {
  test(`financial operations as ${who.roles[0]}: every view loads from the API; a view the API refuses says so; axe clean, no failed call`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const log = await signIn(page, who);
    for (const v of FIN) {
      await page.goto(`/pay-control/operations?view=${v}`); await expect(page.getByTestId("pcc-operations")).toBeVisible(); await settle(page);
      await expect(page.getByTestId(`panel-${PANEL[v]}-forbidden`), `${v} for ${who.roles[0]}`).toHaveCount(REFUSED[who.roles[0]!]!.includes(v) ? 1 : 0);
      expect(await axe(page), v).toEqual([]);
    }
    expect(log.errors).toEqual([]); expect(log.failed).toEqual([]);
  });
}

test("lists and detail: exact search finds the seeded payment; detail shows the real attempt, routing decision, refund and ledger postings; no payer data", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, FINANCE);
  await page.goto("/pay-control/operations?view=transactions"); await settle(page);
  await page.locator("#tx-q").fill("apt_pcc_refunded"); await page.locator("#tx-q").press("Enter"); await settle(page);
  await expect(page.getByTestId("tx-row")).toHaveCount(1);
  await page.locator('[data-testid^="tx-open-"]').first().click(); await settle(page);
  const d = page.getByTestId("tx-detail");
  await expect(d.getByTestId("tx-attempts")).toContainText("acct_synth_eg");
  await expect(d.getByTestId("tx-decisions")).toContainText("acct_synth_eg");
  await expect(d.getByTestId("tx-refunds-row")).toHaveCount(1);
  await expect(d.getByTestId("tx-ledger")).not.toBeEmpty();
  expect(await axe(page)).toEqual([]);
  expect(await page.getByRole("main").innerText()).not.toMatch(/\+20\d{8,}|pcc_ui_|"sub"/);
  await page.goto("/pay-control/operations?view=refunds"); await settle(page); await expect(page.getByTestId("refunds-row")).toHaveCount(1);
  await page.goto("/pay-control/operations?view=reconciliation"); await settle(page); await expect(page.getByTestId("recon-exceptions")).toContainText("PCC-UNKNOWN-1");
});

test("disputes, settlement files and reconciliation runs on real rows (super admin)", async ({ page }) => {
  await signIn(page, SUPER);
  await page.goto("/pay-control/operations?view=disputes"); await settle(page); await expect(page.getByTestId("disputes")).toContainText("DSP-PCC-1");
  await page.goto("/pay-control/operations?view=settlements"); await settle(page); await expect(page.getByTestId("settlements")).toContainText("pcc-settlement.csv");
  await page.goto("/pay-control/operations?view=reconciliation"); await settle(page); await expect(page.getByTestId("recon-runs-row")).toHaveCount(1); await expect(page.getByTestId("recon-exceptions")).toContainText("PCC-UNKNOWN-1");
  expect(await axe(page)).toEqual([]);
});

test("attempts: the outcome-unknown attempt is listed by the API with its account (super admin)", async ({ page }) => {
  await signIn(page, SUPER); await page.goto("/pay-control/operations?view=attempts"); await settle(page);
  await page.locator("#at-st").selectOption("UNKNOWN"); await settle(page);
  await expect(page.getByTestId("attempts-row")).toHaveCount(1); await expect(page.getByTestId("attempts")).toContainText("acct_synth_eg");
});

// ── credentials: state by name, never a value ──
test("credential status: the API resolves the references; SET and MISSING by name, the value never reaches the page", async ({ page }) => {
  await signIn(page, FINANCE); await page.goto("/pay-control/providers"); await settle(page);
  await page.getByTestId("open-acct_synth_eg").click(); await settle(page);
  await expect(page.getByTestId("cred-apiKey")).toHaveText(/Set|SET/i); await expect(page.getByTestId("cred-webhook")).toHaveText(/Missing|MISSING/i);
  await expect(page.getByTestId("secret-refs")).toContainText("env:KX_PCC_SYNTH_KEY");
  expect(await page.content()).not.toContain(SECRET_VALUE);
  await page.goto("/pay-control/governance"); await settle(page); expect(await page.content()).not.toContain(SECRET_VALUE);
});

// ── role rules enforced by the API ──
test("roles: ops_admin is refused money detail by the API and reads the rest; finance sees no lifecycle action; marketing cannot open the centre", async ({ page, browser }) => {
  await signIn(page, OPS); await page.goto("/pay-control/operations?view=transactions"); await settle(page);
  await expect(page.getByTestId("panel-transactions-forbidden")).toBeVisible();
  expect((await api("GET", "/admin/payments/transactions", OPS)).status).toBe(403);
  await page.goto("/pay-control/providers"); await settle(page); await expect(page.getByTestId("accounts")).toContainText("acct_synth_eg");
  const f = await as(browser, FINANCE); await f.page.goto("/pay-control/providers"); await settle(f.page);
  await f.page.getByTestId("open-acct_paymob_eg").click(); await expect(f.page.getByTestId("action-suspend")).toHaveCount(0); await f.close();
  expect((await api("POST", "/admin/payments/control-plane/kill-switches", FINANCE, { target: "acct_synth_eg", reason: "finance cannot stop providers" })).status).toBe(403);
  const m = await as(browser, { sub: "pcc_ui_marketing", roles: ["marketing"] }); await m.page.goto("/pay-control"); await expect(m.page.getByTestId("no-access-page")).toBeVisible(); await m.close();
});

// ── routing simulation by the API ──
test("simulate: the API routes an EGP card payment to the synthetic account by rule synth_first; USD has no eligible account and says why", async ({ page }) => {
  await signIn(page, OPS); await page.goto("/pay-control/routing"); await settle(page);
  await page.locator("#sim-country").selectOption("EG"); await page.locator("#sim-amount").fill("150.00"); await page.locator("#sim-method").selectOption("card");
  await page.locator("#sim-env").selectOption("SIMULATED"); await page.locator("#sim-product").fill("kiorly-clinic");
  const [req] = await Promise.all([page.waitForRequest((r) => r.url().endsWith("/control-plane/simulate")), page.getByTestId("sim-go").click()]);
  expect(JSON.parse(req.postData()!).doc).toBeUndefined();
  await expect(page.getByTestId("sim-chosen")).toHaveText("acct_synth_eg"); await expect(page.getByTestId("decision-view")).toContainText("synth_first");
  expect(await axe(page)).toEqual([]);
});

// ── maker-checker (serial: each step changes the configuration in force) ──
test.describe.serial("changes go through the API's maker-checker", () => {
  const MAKER: Who = { sub: "pcc_ui_maker", roles: ["super_admin"], stepUp: true };
  const CHECKER: Who = { sub: "pcc_ui_checker", roles: ["super_admin"], stepUp: true };
  let version = 0;

  test("without a fresh step-up the API refuses the proposal and the console asks to verify again", async ({ page }) => {
    await signIn(page, SUPER); await page.goto("/pay-control/providers"); await settle(page);
    await page.getByTestId("open-acct_paymob_eg").click(); await page.getByTestId("action-suspend").click();
    await expect(page.getByTestId("dry-run-valid")).toBeVisible();
    await page.getByTestId("propose-reason").fill("Bank outage reported, stop new payments"); await page.getByTestId("propose-submit").click();
    await expect(page.getByTestId("step-up-needed")).toBeVisible();
  });

  test("retire is blocked by the API while the account still has open money", async ({ page }) => {
    await signIn(page, MAKER); await page.goto("/pay-control/providers"); await settle(page);
    await page.getByTestId("open-acct_synth_eg").click(); await settle(page);
    await expect(page.getByTestId("retire-blockers")).toBeVisible();
    const r = await api("GET", "/admin/payments/control-plane/accounts/acct_synth_eg/retirement", MAKER); expect(r.body.clear).toBe(false);
  });

  test("maker proposes a suspension (API dry run), cannot approve it; a second super admin approves; the account is suspended in the version in force", async ({ page, browser }) => {
    await signIn(page, MAKER); await page.goto("/pay-control/providers"); await settle(page);
    await page.getByTestId("open-acct_paymob_eg").click(); await page.getByTestId("action-suspend").click();
    await expect(page.getByTestId("dry-run-valid")).toBeVisible(); await expect(page.getByTestId("propose-submit")).toBeDisabled();
    await page.getByTestId("propose-reason").fill("WS6 real-stack: suspend Paymob for a bank outage");
    const [resp] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/control-plane/proposals") && r.request().method() === "POST"), page.getByTestId("propose-submit").click()]);
    expect(resp.status()).toBe(201); const prop = await resp.json() as { id: string; version: number }; version = prop.version; expect(version).toBeGreaterThan(0);
    await expect(page.getByTestId("proposed")).toContainText(String(version));
    await page.goto("/pay-control/governance"); await settle(page);
    await expect(page.getByTestId(`approve-${version}`)).toBeDisabled(); // the author cannot approve
    expect((await api("POST", `/admin/payments/control-plane/proposals/${prop.id}/approve`, MAKER)).status, "the API refuses the author too").toBeGreaterThanOrEqual(400);
    const c = await as(browser, CHECKER); await c.page.goto("/pay-control/governance"); await settle(c.page);
    await c.page.getByTestId(`diff-${version}`).click(); await expect(c.page.getByTestId("diff-list")).toContainText("lifecycle");
    const [ap] = await Promise.all([c.page.waitForResponse((r) => r.url().includes("/approve") && r.request().method() === "POST"), c.page.getByTestId(`approve-${version}`).click()]);
    expect(ap.status()).toBeLessThan(300);
    await c.page.goto("/pay-control/providers"); await settle(c.page);
    await expect(c.page.getByTestId("pcc-version")).toContainText(String(version));
    await c.page.getByTestId("open-acct_paymob_eg").click(); await expect(c.page.getByTestId("lifecycle-now")).toHaveText(/Suspended/i);
    expect(c.log.failed).toEqual([]); await c.close();
    const inForce = await api("GET", "/admin/payments/control-plane", CHECKER);
    expect(inForce.body.version).toBe(version); expect(inForce.body.doc.providerAccounts.find((a: { id: string }) => a.id === "acct_paymob_eg").lifecycle).toBe("SUSPENDED");
  });

  test("emergency stop: ops engages it, the lift needs a second person with a fresh step-up; simulation refuses the stopped account meanwhile", async ({ page, browser }) => {
    const A: Who = { sub: "pcc_ui_ops_a", roles: ["ops_admin"], stepUp: true };
    await signIn(page, A); await page.goto("/pay-control/governance"); await settle(page);
    await page.locator("#ks-target").selectOption("acct_synth_eg"); await page.locator("#ks-reason").fill("WS6 real-stack: provider incident drill");
    const [k] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/control-plane/kill-switches") && r.request().method() === "POST"), page.getByTestId("kill-go").click()]);
    expect(k.status()).toBeLessThan(300); const ks = await k.json() as { id: string };
    await expect(page.getByTestId("pcc-kill-active")).toBeVisible();
    // while stopped, the API's simulation does not route to the account
    const sim = await api("POST", "/admin/payments/control-plane/simulate", A, { contexts: [{ product: "kiorly-clinic", tenantRef: "org_1", country: "EG", currency: "EGP", amountMinor: 1000, method: "card", environment: "SIMULATED" }] });
    expect(sim.body.decisions[0].chosen).not.toBe("acct_synth_eg");
    await page.getByTestId(`request-lift-${ks.id}`).click(); await settle(page);
    await expect(page.getByTestId(`lift-${ks.id}`)).toBeDisabled(); // the requester cannot lift
    const noStep = await as(browser, { sub: "pcc_ui_ops_b", roles: ["ops_admin"] }); await noStep.page.goto("/pay-control/governance"); await settle(noStep.page);
    await noStep.page.getByTestId(`lift-${ks.id}`).click(); await expect(noStep.page.getByTestId("step-up-needed")).toBeVisible(); await noStep.close();
    const B = await as(browser, { sub: "pcc_ui_ops_b", roles: ["ops_admin"], stepUp: true }); await B.page.goto("/pay-control/governance"); await settle(B.page);
    const [l] = await Promise.all([B.page.waitForResponse((r) => r.url().includes(`/kill-switches/${ks.id}/lift`)), B.page.getByTestId(`lift-${ks.id}`).click()]);
    expect(l.status()).toBeLessThan(300);
    await expect(B.page.getByTestId("pcc-kill-active")).toHaveCount(0); expect(await axe(B.page)).toEqual([]); await B.close();
    expect((await api("GET", "/admin/payments/control-plane", A)).body.killSwitches).toEqual([]);
  });
});
