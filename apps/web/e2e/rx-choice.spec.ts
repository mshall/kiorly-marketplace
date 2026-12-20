/* eslint-disable @typescript-eslint/no-explicit-any -- response captures over the patient wire shape */
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";

/**
 * eRx P2-5 in the patient web: choose a connected pharmacy for an issued prescription (confirm dialog states what is shared), then change it while nothing was dispensed; a dispensed prescription locks it.
 * English and Arabic RTL, phone and desktop, axe serious and critical = 0, no horizontal overflow. The API is a stateful fake (the rules themselves are proven by the platform integration tests).
 */
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js"), path.resolve(process.cwd(), "../../../kiorex-account/node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const json = (b: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(b) });
const ELIGIBLE = [{ id: "br_z", partnerId: "reg_z", name: "Zeta Pharmacy", pickup: true, deliveryEnabled: true }, { id: "br_a", partnerId: "reg_a", name: "Alpha Pharmacy", pickup: true, deliveryEnabled: false }];

async function open(page: Page, lang: "en" | "ar", st: { chosen: any; dispensed: boolean; puts: any[] }) {
  const access = `${b64({ alg: "none" })}.${b64({ sub: "sub_pw", kx_roles: [] })}.x`;
  const user = { id_token: access, access_token: access, token_type: "Bearer", scope: "openid profile", expires_at: Math.floor(Date.now() / 1000) + 3600, profile: { sub: "sub_pw", name: "Amira" } };
  await page.addInitScript(([k, v, l]) => { sessionStorage.setItem(k!, v!); try { localStorage.setItem("kx-lang", l!); } catch { /* ignore */ } }, ["oidc.user:http://localhost:4400:kiorly-web", JSON.stringify(user), lang]);
  await page.route("**/api/v1/**", (r) => r.fulfill(json([])));
  await page.route("**/api/v1/flags/effective**", (r) => r.fulfill(json({ flags: {} })));
  await page.route("http://localhost:4400/**", (r) => r.abort());
  await page.route("**/api/v1/me/prescriptions", (r) => r.fulfill(json([{ id: "kx_rec_1", kind: "PRESCRIPTION", title: "Prescription", signedAt: "2026-11-30T09:00:00Z", createdAt: "2026-11-30T09:00:00Z", status: "ACTIVE" }])));
  await page.route("**/api/v1/me/vault/kx_rec_1", (r) => r.fulfill(json({ id: "kx_rec_1", kind: "PRESCRIPTION", prescription: { items: [{ name: "Amoxicillin 500 mg", dose: "1 capsule", frequency: "3 times a day" }], itemsAvailable: true }, verification: { qrPayload: "kxrx2.test.payload" } })));
  await page.route("**/api/v1/me/prescriptions/kx_rec_1/pharmacy", async (r: Route) => {
    if (r.request().method() === "PUT") {
      const body = r.request().postDataJSON(); st.puts.push(body);
      const p = ELIGIBLE.find((e) => e.id === body.pharmacyId)!;
      const previous = st.chosen?.name ?? null;
      st.chosen = { partnerId: p.partnerId, pharmacyId: p.id, name: p.name, chosenAt: "2026-11-30T10:00:00Z", handoff: "NOT_SENT_BY_CLINIC" };
      return r.fulfill(json({ changed: true, unchanged: false, previousNotified: !!previous, released: 0 }));
    }
    return r.fulfill(json({ prescription: { recordId: "kx_rec_1", state: "ACTIVE" }, eligible: ELIGIBLE.slice().sort((a, b) => a.name.localeCompare(b.name)), eligibleUnavailable: false, chosen: st.chosen, canChange: !st.dispensed, changeBlocked: st.dispensed ? "RX_ALREADY_DISPENSED" : null, withdrawnPartnerIds: [], dataShared: ["MEDICINES_AND_DOSES", "PRESCRIBER_AND_CLINIC", "PATIENT_REFERENCE", "CONSENT_PROOF"] }));
  });
  await page.goto(`/${lang}/records?tab=prescriptions`);
}
const axeSerious = async (page: Page) => { await page.mouse.move(0, 0); await page.waitForTimeout(500); await page.addScriptTag({ path: AXE! }); return page.evaluate(async () => { const r = await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }); return r.violations.filter((v: any) => v.impact === "serious" || v.impact === "critical").map((v: any) => `${v.id}: ${v.nodes.slice(0, 2).map((n: any) => n.target.join(" ")).join(" | ")}`); }); };

for (const lang of ["en", "ar"] as const) for (const w of [360, 1280]) {
  test(`choose, then change pharmacy (${lang}, ${w}px): alphabetical list, confirm dialog says what is shared, previous pharmacy is told, no overflow, axe clean`, async ({ page }) => {
    expect(AXE, "axe-core installed").toBeTruthy();
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    const st = { chosen: null as any, dispensed: false, puts: [] as any[] };
    await page.setViewportSize({ width: w, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, lang, st);
    await expect(page.getByTestId("rxc-section")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.getAttribute("dir"))).toBe(lang === "ar" ? "rtl" : "ltr");
    const names = await page.getByTestId("rxc-option").evaluateAll((els) => els.map((e) => e.getAttribute("data-pharmacy")));
    expect(names).toEqual(["br_a", "br_z"]); // alphabetical (Alpha before Zeta), not by anything else
    await expect(page.locator("body")).not.toContainText(/commission|عمولة/i);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), "no horizontal overflow").toBe(true);
    expect(await axeSerious(page)).toEqual([]);

    await page.locator('[data-testid="rxc-option"][data-pharmacy="br_z"] input').check();
    await page.getByTestId("rxc-choose").click();
    const dlg = page.getByTestId("rxc-confirm-dialog");
    await expect(dlg).toBeVisible();
    await expect(dlg.getByTestId("rxc-share-list").locator("li")).toHaveCount(4);
    await expect(dlg.getByTestId("rxc-change-note")).toHaveCount(0); // first choice: no previous pharmacy
    expect(await axeSerious(page)).toEqual([]);
    expect(st.puts).toEqual([]); // nothing is sent before the confirmation
    await page.getByTestId("rxc-confirm").click();
    await expect(dlg).toHaveCount(0);
    expect(st.puts).toEqual([{ partnerId: "reg_z", pharmacyId: "br_z", acknowledgedShare: true }]);
    await expect(page.getByTestId("rxc-current")).toHaveAttribute("data-handoff", "NOT_SENT_BY_CLINIC");

    await page.locator('[data-testid="rxc-option"][data-pharmacy="br_a"] input').check();
    await page.getByTestId("rxc-choose").click();
    await expect(page.getByTestId("rxc-change-note")).toContainText("Zeta");
    expect(await axeSerious(page)).toEqual([]);
    await page.getByTestId("rxc-confirm").click();
    await expect(dlg).toHaveCount(0);
    expect(st.puts.at(-1)).toEqual({ partnerId: "reg_a", pharmacyId: "br_a", acknowledgedShare: true });
    await expect(page.getByTestId("rxc-current")).toContainText("Alpha");
    expect(errors).toEqual([]);
  });
}

test("a dispensed prescription locks the choice and says why (en)", async ({ page }) => {
  const st = { chosen: { partnerId: "reg_a", pharmacyId: "br_a", name: "Alpha Pharmacy", chosenAt: "2026-11-30T10:00:00Z", handoff: "DELIVERED" }, dispensed: true, puts: [] as any[] };
  await open(page, "en", st);
  await expect(page.getByTestId("rxc-blocked")).toHaveAttribute("data-code", "RX_ALREADY_DISPENSED");
  await expect(page.getByTestId("rxc-choose")).toBeDisabled();
  for (const radio of await page.locator('[data-testid="rxc-option"] input').all()) await expect(radio).toBeDisabled();
});
