import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { SignJWT, importJWK, type JWK } from "jose";

/**
 * OB-15 Provider Operations Center and OB-21 provisioning and enterprise onboarding on the REAL stack: the kiorex-platform API on a private Postgres with
 * synthetic applications, cases, runs and agents (provider-ops-real/seed.mjs), no /api stubs. Covered: every module in English and Arabic, light and dark,
 * and Arabic at phone width, axe WCAG 2.1 AA (serious and critical must be zero), no page error, no failed API call; the queue inbox with a breached and
 * escalated case; a provider message through the MessagingHub that pauses the SLA; maker-checker (the proposer cannot approve, a second person does); a
 * compensated provisioning failure retried from its case; an enterprise roster uploaded, approved by a second super admin and run; the role gate.
 */
const STATE = path.resolve(process.cwd(), "test-results/pay-control-real/.state/issuer-key.json");
const SEED = path.resolve(process.cwd(), "test-results/provider-ops-real/seed.json");
const SHOTS = "test-results/provider-ops-real/shots";
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
const stack = () => JSON.parse(readFileSync(STATE, "utf8")) as { privateJwk: JWK; issuer: string; api: string };
const seed = () => JSON.parse(readFileSync(SEED, "utf8")) as { apps: Record<string, string>; cases: Record<string, string> };

async function token(sub: string, roles: string[]) {
  const s = stack(); const key = await importJWK(s.privateJwk, "RS256");
  return new SignJWT({ kx_roles: roles, name: sub }).setProtectedHeader({ alg: "RS256", kid: "pcc-real" }).setIssuer(s.issuer).setAudience("kiorly-api").setSubject(sub).setIssuedAt().setExpirationTime("1h").sign(key);
}
type Who = { sub: string; roles: string[]; lang?: "en" | "ar"; theme?: "light" | "dark" };
async function signIn(page: Page, w: Who) {
  const s = stack(); const access = await token(w.sub, w.roles);
  const user = { access_token: access, id_token: access, token_type: "Bearer", scope: "openid profile", profile: { sub: w.sub, name: w.sub, kx_roles: w.roles }, expires_at: Math.floor(Date.now() / 1000) + 3600 };
  await page.addInitScript(([k, v, l, th]) => { sessionStorage.setItem(k!, v!); try { localStorage.setItem("kx-lang", l!); localStorage.setItem("kx-theme", th!); } catch { /* ignore */ } }, [`oidc.user:${s.issuer}:kiorly-ops`, JSON.stringify(user), w.lang ?? "en", w.theme ?? "light"]);
  const errors: string[] = []; const failed: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => { if (r.url().includes("/api/v1/") && r.status() >= 500) failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  return { errors, failed };
}
async function as(browser: Browser, w: Who) { const ctx = await browser.newContext(); const page = await ctx.newPage(); const log = await signIn(page, w); return { page, log, close: () => ctx.close() }; }
async function api(method: string, p: string, w: Who, body?: unknown) {
  const r = await fetch(`${stack().api}/api/v1${p}`, { method, headers: { authorization: `Bearer ${await token(w.sub, w.roles)}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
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

const SUPER: Who = { sub: "pops_ui_super", roles: ["super_admin"] };
const SUPER2: Who = { sub: "pops_ui_super_2", roles: ["super_admin"] };
const DOC_A: Who = { sub: "pops_ui_doc_a", roles: ["ops_admin"] };
const RISK_A: Who = { sub: "pops_ui_risk_a", roles: ["ops_admin"] };
const RISK_B: Who = { sub: "pops_ui_risk_b", roles: ["ops_admin"] };
const TECH: Who = { sub: "pops_ui_tech", roles: ["ops_admin"] };

test.skip(!existsSync(STATE) && process.env.POPS_REAL_REQUIRED !== "1", "needs the private stack (playwright.providerops-real.config.ts)");
test.beforeAll(() => { expect(AXE, "axe-core must be installed").toBeTruthy(); expect(existsSync(SEED), "the global setup seeds the stack").toBe(true); mkdirSync(SHOTS, { recursive: true }); });

// ── every module, real data, EN/AR, light/dark, axe ──
const MODULES: Array<[string, () => string, (p: Page) => Promise<void>]> = [
  ["inbox", () => "/provider-ops", async (p) => { await expect(p.getByTestId("pops-queue-MISSING_DOCUMENTS")).toBeVisible(); await expect(p.getByTestId("pops-cases-row").first()).toBeVisible(); await expect(p.getByTestId("pops-breached")).toBeVisible(); }],
  ["case", () => `/provider-ops/cases/${seed().cases.verification}`, async (p) => { await expect(p.getByTestId("pops-case-status")).toBeVisible(); await expect(p.getByTestId("pops-tasks")).toBeVisible(); await expect(p.getByTestId("pops-history")).toContainText(/Escalated|صُعدت/); }],
  ["provisioning", () => "/provider-ops/provisioning", async (p) => { await expect(p.getByTestId("prov-run").first()).toBeVisible(); await expect(p.getByTestId("prov-templates")).toBeVisible(); }],
  ["enterprise", () => "/provider-ops/enterprise", async (p) => { await expect(p.getByTestId("ent-parent")).toBeVisible(); }],
];
for (const [mod, to, check] of MODULES) for (const lang of ["en", "ar"] as const) for (const theme of ["light", "dark"] as const) {
  test(`${mod} ${lang} ${theme}: real API data, direction, axe clean, no page error or failed API call`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const log = await signIn(page, { ...SUPER, lang, theme });
    await page.goto(to()); await expect(page.getByTestId("provider-ops")).toBeVisible(); await settle(page);
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    await check(page); await settle(page);
    expect(await axe(page)).toEqual([]);
    expect(log.errors).toEqual([]); expect(log.failed).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${mod}-${lang}-${theme}.png`, fullPage: true });
  });
}
for (const [mod, to, check] of MODULES) {
  test(`${mod} Arabic at phone width: no horizontal page scroll, axe clean`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const log = await signIn(page, { ...SUPER, lang: "ar" });
    await page.goto(to()); await expect(page.getByTestId("provider-ops")).toBeVisible(); await settle(page); await check(page); await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await axe(page)).toEqual([]);
    expect(log.errors).toEqual([]); expect(log.failed).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${mod}-ar-phone.png`, fullPage: true });
  });
}

test.describe.serial("workflows on real data", () => {
  test("inbox: the queue tile filters the cases; the breached case is escalated to a super admin", async ({ page }) => {
    await signIn(page, SUPER); await page.goto("/provider-ops"); await settle(page);
    await page.getByTestId("pops-queue-VERIFICATION_FAILURE").click(); await settle(page);
    const rows = page.getByTestId("pops-cases-row");
    await expect(rows).toHaveCount(1); await expect(rows.first()).toContainText(seed().apps.verif); await expect(rows.first().getByTestId("sla-breached")).toBeVisible();
    await page.getByTestId("pops-filter-breached").check(); await settle(page); await expect(rows).toHaveCount(1);
    const c = (await api("GET", `/admin/provider-ops/cases/${seed().cases.verification}`, SUPER)).body;
    expect(c.escalationLevel).toBe(3);
  });

  test("asking the provider: an e-mail through the MessagingHub, the case waits with its SLA paused", async ({ page }) => {
    await signIn(page, DOC_A); await page.goto(`/provider-ops/cases/${seed().cases.missingDocs}`); await settle(page);
    await expect(page.getByTestId("pops-required-action")).toContainText("missing documents");
    await page.getByTestId("pops-action").selectOption("REQUEST_PROVIDER_ACTION");
    await page.getByTestId("pops-resolve").click();
    await expect(page.getByTestId("pops-resolve-result")).toContainText("SLA is paused");
    await expect(page.getByTestId("pops-case-status")).toContainText("Waiting for provider");
    await expect(page.getByTestId("sla-paused")).toBeVisible();
    await expect(page.getByTestId("pops-history")).toContainText("Message to provider");
    const c = (await api("GET", `/admin/provider-ops/cases/${seed().cases.missingDocs}`, SUPER)).body;
    expect(c.events.find((e: { kind: string }) => e.kind === "MESSAGE").data).toMatchObject({ channel: "EMAIL", ok: true });
  });

  test("maker-checker: the proposer sees their own proposal and cannot approve; a second skilled person approves and both risk cases close", async ({ browser }) => {
    const a = await as(browser, RISK_A); const id = seed().cases.highRisk;
    await a.page.goto(`/provider-ops/cases/${id}`); await settle(a.page);
    await a.page.getByTestId("pops-action").selectOption("CLEAR_RISK_SIGNAL");
    await expect(a.page.getByTestId("pops-checker-note")).toBeVisible();
    await a.page.getByTestId("pops-resolve").click();
    await expect(a.page.getByTestId("pops-approval")).toBeVisible(); await expect(a.page.getByTestId("pops-own-proposal")).toBeVisible();
    await expect(a.page.getByTestId("pops-approve")).toHaveCount(0);
    expect((await api("POST", `/admin/provider-ops/cases/${id}/approve`, RISK_A)).body.code).toBe("MAKER_CANNOT_CHECK");
    await a.close();
    const b = await as(browser, RISK_B);
    await b.page.goto(`/provider-ops/cases/${id}`); await settle(b.page);
    await b.page.getByTestId("pops-approve").click();
    await expect(b.page.getByTestId("pops-case-status")).toContainText("Resolved");
    expect(b.log.errors).toEqual([]); expect(b.log.failed).toEqual([]);
    await b.close();
    expect((await api("GET", `/admin/provider-ops/cases/${seed().cases.identity}`, SUPER)).body.status).toBe("RESOLVED");
  });

  test("claim, note, and assignment only to a skilled agent", async ({ page }) => {
    await signIn(page, TECH); await page.goto(`/provider-ops/cases/${seed().cases.outage}`); await settle(page);
    await page.getByTestId("pops-note").fill("Registry answered again at 10:40; checked by hand.");
    await page.getByTestId("pops-add-note").click(); await expect(page.getByTestId("pops-history")).toContainText("checked by hand");
    await expect(page.getByTestId("pops-assign-to").locator("option")).toHaveCount(2); // auto-route + the one TECHNICAL agent
    await page.getByTestId("pops-action").selectOption("ACKNOWLEDGE"); await page.getByTestId("pops-resolve").click();
    await expect(page.getByTestId("pops-case-status")).toContainText("Resolved");
  });

  test("provisioning: the compensated failure is a P1 case; retrying from the case runs attempt 2 and the application moves on", async ({ page }) => {
    await signIn(page, TECH); await page.goto("/provider-ops/provisioning"); await settle(page);
    await page.getByTestId("prov-filter").fill(seed().apps.provBad); await settle(page);
    await expect(page.getByTestId("prov-run")).toHaveCount(2); await expect(page.getByTestId("prov-run-status").first()).toContainText("Undone");
    await page.goto(`/provider-ops/cases/${seed().cases.provisioning}`); await settle(page);
    await page.getByTestId("pops-action").selectOption("RETRY_PROVISIONING"); await page.getByTestId("pops-resolve").click();
    await expect(page.getByTestId("pops-case-status")).toContainText("Resolved");
    await page.goto("/provider-ops/provisioning"); await settle(page); await page.getByTestId("prov-filter").fill(seed().apps.provBad); await settle(page);
    await expect(page.getByTestId("prov-run")).toHaveCount(4);
    expect((await api("GET", `/provider-applications/${seed().apps.provBad}`, SUPER)).body.status).toBe("AWAITING_READINESS");
  });

  test("enterprise: roster upload through the import quarantine, dry run with reuse, approval by a second super admin, run, units", async ({ browser }) => {
    const a = await as(browser, SUPER);
    await a.page.goto("/provider-ops/enterprise"); await settle(a.page);
    await a.page.getByTestId("ent-parent").fill(seed().apps.parent); await a.page.getByTestId("ent-create").click();
    await a.page.getByTestId("ent-created").click(); await settle(a.page);
    await a.page.getByTestId("ent-roster").setInputFiles({ name: "roster.csv", mimeType: "text/csv", buffer: Buffer.from("unit_ref,kind,verticals,own_bank_account\nb1,BRANCH,CLINIC,\nb2,BRANCH,CLINIC,yes\np1,PROFESSIONAL,CLINIC,\nx9,WRONG,CLINIC,\n") });
    await expect(a.page.getByTestId("ent-roster-result")).toContainText("3 units staged");
    await expect(a.page.getByTestId("ent-roster-errors")).toContainText("Row 5");
    await expect(a.page.getByTestId("ent-report")).toContainText("Commercial registration");
    await a.page.getByTestId("ent-request").click(); await expect(a.page.getByTestId("ent-own")).toBeVisible();
    const url = a.page.url(); await a.close();
    const b = await as(browser, SUPER2);
    await b.page.goto(new URL(url).pathname); await settle(b.page);
    await b.page.getByTestId("ent-approve").click(); await expect(b.page.getByTestId("ent-status")).toContainText("Approved");
    await b.page.getByTestId("ent-execute").click(); await expect(b.page.getByTestId("ent-run")).toContainText("3 units done, 0 failed");
    await expect(b.page.getByTestId("ent-status")).toContainText("Completed");
    await expect(b.page.getByTestId("ent-units-row")).toHaveCount(3);
    expect(await axe(b.page)).toEqual([]);
    expect(b.log.errors).toEqual([]); expect(b.log.failed).toEqual([]);
    await b.close();
  });

  test("roles: finance and marketing get the no-access page; the API refuses them too", async ({ browser }) => {
    for (const w of [{ sub: "pops_ui_fin", roles: ["finance"] }, { sub: "pops_ui_mkt", roles: ["marketing"] }]) {
      const x = await as(browser, w); await x.page.goto("/provider-ops"); await expect(x.page.getByTestId("no-access-page")).toBeVisible(); await x.close();
      expect((await api("GET", "/admin/provider-ops/summary", w)).status).toBe(403);
    }
  });
});
