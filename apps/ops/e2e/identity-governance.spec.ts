/* eslint-disable @typescript-eslint/no-explicit-any -- axe result shape */
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Identity Governance Center in a real browser, Arabic RTL and English, phone and desktop: every tab renders, no horizontal overflow, axe serious and critical = 0,
 * no page error. /api is answered by the test with synthetic records; roles and maker-checker are proven by the API integration suite.
 */
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
const SHOTS = process.env.IDG_SHOTS;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const session = (roles: string[]) => {
  const access = `${b64({ alg: "none" })}.${b64({ sub: "pw-steward", kx_roles: roles })}.x`;
  return JSON.stringify({ id_token: access, session_state: null, access_token: access, token_type: "Bearer", scope: "openid profile", expires_at: Math.floor(Date.now() / 1000) + 3600, profile: { sub: "pw-steward", name: "Steward", kx_roles: roles } });
};
const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const queues = {
  domains: [
    { entityType: "ORGANIZATION", duplicates: 1, pendingProposals: [{ id: "prop_synthetic_1", kind: "MERGE" }], unverified: ["org_1"], suspended: [], suspendedMappings: [{ id: "map_1", product: "KIORLY_LAB" }] },
    { entityType: "PRACTITIONER", duplicates: 0, pendingProposals: [], unverified: [], suspended: [], suspendedMappings: [] },
  ],
  credentialVerification: [{ id: "cred_1", type: "LICENCE", subjectKind: "PRACTITIONER", status: "SUBMITTED" }], revokedCredentials: [], accountClaims: [],
  ownershipDisputes: [{ id: "rel_1", type: "OWNS", targetKind: "ORGANIZATION", status: "UNDER_VERIFICATION" }], membershipDisputes: [], relationshipDisputes: [],
  migrationExceptions: [{ runId: "run_1", source: "LAB_FACILITIES", count: 2 }], patientConflicts: 3, locks: { merge: true, migrationApply: true },
};

async function open(page: Page, lang: string) {
  await page.addInitScript(([k, v, l]) => { sessionStorage.setItem(k!, v!); localStorage.setItem("kx-lang", l!); localStorage.setItem("kx-theme", "light"); }, ["oidc.user:http://localhost:4400:kiorly-ops", session(["super_admin"]), lang]);
  await page.route("**/api/v1/**", (r) => r.fulfill(json([])));
  await page.route("http://localhost:4400/**", (r) => r.abort());
  await page.route("**/api/v1/identity/**", (r) => {
    const p = new URL(r.request().url()).pathname.replace("/api/v1/identity/", "");
    if (p === "governance/queues") return r.fulfill(json(queues));
    if (p === "governance/duplicates") return r.fulfill(json([{ id: "cand_1", aId: "org_1", bId: "org_2", strength: "STRONG", reasons: ["SAME_IDENTIFIER"] }]));
    if (p === "migration/runs") return r.fulfill(json([{ id: "run_1", source: "LAB_FACILITIES", status: "DRY_RUN", summary: {} }]));
    if (p === "migration/runs/run_1/summary") return r.fulfill(json({ runId: "run_1", status: "DRY_RUN", total: 3, byEntity: {}, plan: { mapOnApply: 1, alreadyMapped: 0, needsReview: 1, notInRegistry: 1 }, duplicatesInSources: [[{ localId: "lab_1", product: "KIORLY_LAB" }, { localId: "lab_2", product: "KIORLY_LAB" }]], ambiguous: [] }));
    return r.fulfill(json({}));
  });
  await page.goto("/identity-governance");
  await expect(page.getByTestId("ops-identity-governance")).toBeVisible();
}
const check = async (page: Page, name: string) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.waitForTimeout(600); // entry animations
  await page.addScriptTag({ path: AXE! });
  const bad = await page.evaluate(async () => { const r = await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }); return r.violations.filter((v: any) => ["serious", "critical"].includes(v.impact)).map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`); });
  expect(bad).toEqual([]);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
};

for (const lang of ["ar", "en"]) for (const w of [390, 1440]) {
  test(`identity governance ${lang} ${w}px`, async ({ page }) => {
    expect(AXE, "axe-core installed").toBeTruthy();
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: w, height: 900 });
    await open(page, lang);
    expect(await page.evaluate(() => document.documentElement.getAttribute("dir"))).toBe(lang === "ar" ? "rtl" : "ltr");
    await check(page, `queues-${lang}-${w}`);
    const tabs = page.getByRole("tab");
    await tabs.nth(1).click(); await expect(page.getByTestId("idg-candidates")).toBeVisible(); await check(page, `duplicates-${lang}-${w}`);
    await tabs.nth(2).click(); await expect(page.getByTestId("idg-register")).toBeVisible(); await check(page, `records-${lang}-${w}`);
    await tabs.nth(3).click(); await page.getByTestId("idg-runs").getByRole("button").click(); await expect(page.getByTestId("idg-report")).toBeVisible(); await check(page, `migration-${lang}-${w}`);
    expect(errors).toEqual([]);
  });
}
