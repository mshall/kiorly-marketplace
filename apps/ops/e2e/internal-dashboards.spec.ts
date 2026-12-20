import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { CONSOLE_ROLES, DASHBOARDS_BY_ROLE, ROLE_BRAND } from "../src/lib/roleAccess";

const PORT = Number(process.env.OPS_INTERNAL_E2E_PORT ?? 5291);
const HOST = { kiorex: `http://localhost:${PORT}`, kiorly: `http://admin.kiorly.localhost:${PORT}` } as const;
const AUTHORITY = `http://localhost:${PORT + 1}`;
const LEGACY = ["super_admin", "ops_admin", "finance", "growth_admin", "kiorly_admin", "kiorly_ops"];
const SHOTS = "test-results/internal-dashboards/shots";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Dashboard wire shape of GET /admin/internal/dashboards/:key (aggregates only): one figure card, one not-built card, one rows card. */
const dash = (key: string, brand: string) => ({ key, brand, generatedAt: new Date().toISOString(), sections: [
  { id: "partnerQueue", to: "/partner-onboarding", figures: [{ key: "open", value: 4 }, { key: "awaitingApproval", value: 1, tone: "warn" }], rows: [{ key: "r1", primary: "clinic · EG", secondary: "AWAITING_APPROVAL", end: "2026-12-01" }] },
  { id: "dpaStatus", state: "not_built", figures: [] },
  { id: "commsCost", figures: [{ key: "cost30d", value: 123456, unit: "minor" }, { key: "consentRate30d", value: 61, unit: "percent" }] },
] });

async function signIn(page: Page, roles: string[], lang: "en" | "ar") {
  const access = `${b64({ alg: "none" })}.${b64({ sub: `demo-${roles[0]}`, kx_roles: roles })}.x`;
  const user = { access_token: access, id_token: access, token_type: "Bearer", scope: "openid profile", profile: { sub: `demo-${roles[0]}`, name: `Demo ${roles[0]}` }, expires_at: Math.floor(Date.now() / 1000) + 3600 };
  await page.addInitScript(([k, v, l]) => { sessionStorage.setItem(k, v); try { localStorage.setItem("kx-lang", l); } catch { /* ignore */ } }, [`oidc.user:${AUTHORITY}:kiorly-ops`, JSON.stringify(user), lang]);
  const asked: string[] = [];
  await page.route((u) => u.pathname.startsWith("/api/"), (route) => {
    const u = new URL(route.request().url());
    const m = /\/api\/v1\/admin\/internal\/dashboards\/([^/?]+)/.exec(u.pathname);
    if (m) { asked.push(`${m[1]}?${u.searchParams.get("brand")}`); return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(dash(m[1], u.searchParams.get("brand") ?? "kiorex")) }); }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(u.pathname.includes("unread") ? { count: 0 } : u.pathname.endsWith("/summary") ? { byStatus: {}, counts: {} } : []) });
  });
  return asked;
}

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));

for (const role of CONSOLE_ROLES) {
  const brand = ROLE_BRAND[role] as "kiorex" | "kiorly";
  const first = DASHBOARDS_BY_ROLE[role][0];
  test(`${role} (${brand}) lands on its own dashboard${LEGACY.includes(role) ? " and opens its department tab" : ""}`, async ({ page }) => {
    const asked = await signIn(page, [role], "en");
    await page.goto(`${HOST[brand]}/home`);
    await expect(page.getByTestId("role-home")).toHaveAttribute("data-role", role);
    if (LEGACY.includes(role)) await page.getByTestId(`dash-tab-${brand}:${first}`).click();
    const d = page.getByTestId(`dashboard-${first}`);
    await expect(d).toBeVisible(); await expect(d).toHaveAttribute("data-brand", brand);
    await expect(page.getByTestId("not-built-dpaStatus")).toBeVisible(); // a missing source is said plainly, never a zero
    await expect(page.getByTestId("fig-commsCost-consentRate30d")).toHaveText("61%");
    await expect(page.getByTestId("dash-audited")).toBeVisible();
    expect(asked).toContain(`${first}?${brand}`);
    await page.screenshot({ path: `${SHOTS}/${role}-en.png`, fullPage: true });
  });
}

for (const [role, brand] of [["marketing", "kiorex"], ["kiorly_finance", "kiorly"], ["hr", "kiorex"]] as const) {
  test(`${role}: Arabic, right to left, no horizontal scroll on a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, [role], "ar");
    await page.goto(`${HOST[brand]}/home`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByTestId(`dashboard-${DASHBOARDS_BY_ROLE[role][0]}`)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.screenshot({ path: `${SHOTS}/${role}-ar-mobile.png`, fullPage: true });
  });
}

test("super admin switches to every department of both brands", async ({ page }) => {
  const asked = await signIn(page, ["super_admin", "ops_admin"], "en");
  await page.goto(`${HOST.kiorex}/home`);
  for (const brand of ["kiorex", "kiorly"]) for (const key of DASHBOARDS_BY_ROLE.super_admin) {
    await page.getByTestId(`dash-tab-${brand}:${key}`).click();
    await expect(page.getByTestId(`dashboard-${key}`)).toHaveAttribute("data-brand", brand);
  }
  expect(new Set(asked).size).toBe(16);
});

test("least privilege in the UI: marketing gets the no-access page on flags and no staff or money entries", async ({ page }) => {
  await signIn(page, ["marketing"], "en");
  await page.goto(`${HOST.kiorex}/flags`);
  await expect(page.getByTestId("no-access-page")).toBeVisible(); // the layout answers a route the role may not open with the no-access page in place
  const nav = page.getByTestId("sidebar-nav");
  await expect(nav.locator('a[href="/staff"]')).toHaveCount(0); await expect(nav.locator('a[href="/commissions"]')).toHaveCount(0);
});

test("HR: staff directory and access review pages open in the Kiorly edition", async ({ page }) => {
  await signIn(page, ["kiorly_hr"], "en");
  await page.goto(`${HOST.kiorly}/staff`);
  await expect(page.getByTestId("page-staff")).toBeVisible();
  await page.goto(`${HOST.kiorly}/access-review`);
  await expect(page.getByTestId("page-access-review")).toBeVisible();
  await expect(page.getByTestId("dashboard-access-review")).toHaveAttribute("data-brand", "kiorly");
});
