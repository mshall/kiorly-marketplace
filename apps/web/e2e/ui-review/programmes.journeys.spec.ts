// Signed-in surgical, travel, identity and professional screens: axe, console errors, sideways scroll. Arabic and English, desktop and phone.
// Synthetic data on the private stack only; the medical-travel journey (same run) seeds the surgical records and these tokens match its personas.
// UI_PG=… node e2e/ui-review/private-stack.mjs up && npx playwright test -c playwright.ui.config.ts
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT, importJWK } from "jose";
import { signInAs, stack } from "./session";

const here = path.dirname(fileURLToPath(import.meta.url));
const AXE = path.resolve(here, "../../../../node_modules/axe-core/axe.min.js");
const FLAGS = ["kiorly.surgical_care", "kiorly.surgical_travel", "kiorly.revenue_assurance", "kiorly.identity_relationships", "kiorly.professional_calendar", "kiorly.professional_profiles", "kiorly.professional_workspace"];
const OPS = ["super_admin", "ops_admin"];
const SCREENS: [string, string, string[]][] = [
  ["mt_patient", "/surgery", ["patient"]], ["mt_patient", "/surgical-care", ["patient"]], ["mt_patient", "/surgical-care/discover", ["patient"]], ["mt_patient", "/medical-travel", ["patient"]],
  ["mt_patient", "/health-passport", ["patient"]], ["mt_patient", "/passport", ["patient"]], ["mt_patient", "/identity", ["patient"]],
  ["mt_surgeon", "/pro", ["clinician"]], ["mt_surgeon", "/pro/profile", ["clinician"]], ["mt_surgeon", "/pro/calendar", ["clinician"]], ["mt_surgeon", "/pro/finance", ["clinician"]], ["mt_surgeon", "/pro/surgeon", ["clinician"]],
  ["mt_hospital", "/surgical-care/partners/hospital", ["hospital_partner"]], ["mt_owner", "/medical-travel/agency", ["patient"]], ["mt_owner", "/surgical-care/partners/travel", ["patient"]],
  ["mt_ops", "/surgical-care/ops", OPS], ["mt_ops", "/surgical-care/partners/revenue", OPS], ["mt_ops", "/medical-travel/review", OPS], ["mt_ops", "/identity/ops", OPS],
];
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } } as const;

async function gates(api: APIRequestContext) {
  const s = stack();
  const t = await new SignJWT({ kx_roles: OPS, "cognito:groups": ["super_admin", "ops_admin"], kx_role_assignments: [{ role: "super_admin", productScope: "*", countries: ["*"], verticals: ["*"] }], /* the provider service scopes admin routes by market */ acr: "urn:kiorly:acr:mfa", amr: ["mfa"], auth_time: Math.floor(Date.now() / 1000) }).setProtectedHeader({ alg: "RS256", kid: "ui-review" })
    .setIssuer(s.issuer).setAudience("kiorly-api").setSubject("mt_ops").setIssuedAt().setExpirationTime("1h").sign(await importJWK(s.privateJwk, "RS256"));
  for (const key of FLAGS) {
    const r = await api.put(`${s.api}/api/v1/admin/flags/${key}/gate`, { headers: { authorization: `Bearer ${t}` }, data: { gateId: "UI-REVIEW-GATE", approver: "ui review", approvedOn: "2027-01-01", documentUrl: "https://example.test/fixture" } });
    if (!r.ok()) console.warn(`gate ${key}: ${r.status()}`);
  }
}

test.beforeAll(async ({ playwright }) => { const api = await playwright.request.newContext(); await gates(api); await api.dispose(); });

for (const lang of ["en", "ar"] as const) for (const [vp, size] of Object.entries(VIEWPORTS)) {
  test(`programme screens ${lang} ${vp}`, async ({ browser }) => {
    const problems: string[] = [];
    for (const [sub, url, roles] of SCREENS) {
      const context = await browser.newContext({ viewport: size, storageState: "./e2e/consent-seed.json", baseURL: stack().web });
      const page: Page = await context.newPage();
      await page.addInitScript(([l]) => { try { localStorage.setItem("kx-lang", l); } catch { /* storage unavailable */ } }, [lang]);
      await signInAs(page, sub, { roles });
      page.on("pageerror", (e) => problems.push(`${url} script error: ${e.message.slice(0, 160)}`));
      page.on("response", (r) => { if (r.status() >= 500) problems.push(`${url} ${r.status()} ${new URL(r.url()).pathname}`); });
      await page.goto(url);
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await page.waitForTimeout(800);
      await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
      await page.addScriptTag({ path: AXE });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const found = await page.evaluate(async () => (await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } })).violations.filter((x: any) => x.impact === "serious" || x.impact === "critical").map((x: any) => `${x.id} ${x.nodes.slice(0, 2).map((n: any) => n.target.join(" ")).join(" | ")}`));
      problems.push(...(found as string[]).map((f) => `${url} ${f}`));
      const shape = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth > window.innerWidth + 1, dir: document.documentElement.dir, chars: document.querySelector("main")?.textContent?.trim().length ?? 0 }));
      if (shape.wide) problems.push(`${url} scrolls sideways`);
      if (shape.dir !== (lang === "ar" ? "rtl" : "ltr")) problems.push(`${url} direction ${shape.dir}`);
      if (shape.chars < 20) problems.push(`${url} shows almost nothing`);
      await page.screenshot({ path: path.join(here, "out", "programmes", `${lang}-${vp}`, `${url.replace(/\W+/g, "_")}.png`), fullPage: true });
      await context.close();
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });
}
