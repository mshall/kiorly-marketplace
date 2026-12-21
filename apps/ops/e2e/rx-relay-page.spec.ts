/* eslint-disable @typescript-eslint/no-explicit-any -- response captures and render callbacks over the ops wire shape */
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";

/**
 * eRx relay screen for ops: English and Arabic RTL, 360 and 1280 px, no horizontal overflow, axe (wcag2a, 2aa, 21aa) serious and critical = 0, a full bind with confirmation and note,
 * dismiss needing a note, and the role gate (a finance session sees the no-access page and no relay request is made). The API is a stateful fake; all ids are synthetic.
 */
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const session = (roles: string[]) => {
  const access = `${b64({ alg: "none" })}.${b64({ sub: "pw-ops", kx_roles: roles })}.x`;
  return JSON.stringify({ id_token: access, session_state: null, access_token: access, token_type: "Bearer", scope: "openid profile", expires_at: Math.floor(Date.now() / 1000) + 3600, profile: { sub: "pw-ops", name: "Ops", kx_roles: roles } });
};
const row = (o: Record<string, unknown>): Record<string, unknown> & { id: string; encounterId: string; status: string } => ({ id: "r1", seq: 1, eventId: "ev1", type: "PrescriptionIssued", clinicId: "cl_1", encounterId: "enc_1", prescriptionId: "enc_1", version: 1, registrationId: null, registrationName: null, status: "PARKED", reason: "NO_PHARMACY_BOUND", attempts: 0, nextAttemptAt: null, lastError: null, lastHttpStatus: null, outcome: null, occurredAt: "2026-11-30T10:00:00Z", receivedAt: "2026-11-30T10:00:00Z", sentAt: null, deadAt: null, ...o });
const json = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });

function fake(asked: string[], posts: { path: string; body: any }[]) {
  let items = [row({}), row({ id: "r2", seq: 2, eventId: "ev2", encounterId: "enc_2", status: "DEAD", reason: "ATTEMPTS_EXHAUSTED_OR_REFUSED", registrationId: "reg_1", registrationName: "Alpha Pharmacy", attempts: 8, lastError: "HTTP_403:STANDALONE_MODE" }), row({ id: "r3", seq: 3, eventId: "ev3", encounterId: "enc_3", status: "SENT", reason: null, registrationId: "reg_1", registrationName: "Alpha Pharmacy", attempts: 1 })];
  return async (r: Route) => {
    const u = new URL(r.request().url()); const p = u.pathname.replace("/api/v1/admin/rx-relay", ""); asked.push(u.pathname);
    if (r.request().method() === "POST") {
      const body = r.request().postDataJSON(); posts.push({ path: p, body });
      if (p === "/bind") items = items.map((i) => (i.encounterId === body.encounterId && i.status === "PARKED" ? { ...i, status: "PENDING", registrationId: body.registrationId, registrationName: "Beta Pharmacy", reason: null } : i));
      if (/dismiss$/.test(p)) items = items.map((i) => (`/${i.id}/dismiss` === p ? { ...i, status: "SKIPPED" } : i));
      return r.fulfill(json({ ok: true, bound: true, released: 1, payloadsDropped: 0 }));
    }
    if (p === "/pharmacies") return r.fulfill(json([{ id: "reg_1", name: "Alpha Pharmacy" }, { id: "reg_2", name: "Beta Pharmacy" }]));
    if (p === "/retention") return r.fulfill(json({ dryRun: true, policy: { choiceKeepDays: 14, years: 10, hardDelete: false, yearsRaisedToFloor: false }, payloadsDropped: 0, rowsDeleted: 0, wouldDropPayloads: 2, wouldDeleteRows: 0 }));
    const st = u.searchParams.get("status");
    const shown = st ? items.filter((i) => i.status === st) : items;
    const c = (s: string) => items.filter((i) => i.status === s).length;
    return r.fulfill(json({ stats: { parked: c("PARKED"), pending: c("PENDING"), failed: 0, dead: c("DEAD"), sent: c("SENT"), lagMs: 5000, lagAlert: false, attention: c("PARKED") + c("DEAD") > 0 }, items: shown }));
  };
}
async function open(page: Page, roles: string[], lang: string, asked: string[], posts: { path: string; body: any }[] = []) {
  await page.addInitScript(([k, v, l]) => { sessionStorage.setItem(k!, v!); localStorage.setItem("kx-lang", l!); localStorage.setItem("kx-theme", "light"); }, ["oidc.user:http://localhost:4400:kiorly-ops", session(roles), lang]);
  await page.route("**/api/v1/**", (r) => r.fulfill(json([])));
  await page.route("http://localhost:4400/**", (r) => r.abort());
  await page.route("**/api/v1/admin/rx-relay**", fake(asked, posts));
  await page.goto("/rx-relay");
}
const axeSerious = async (page: Page) => { await page.mouse.move(0, 0); await page.waitForTimeout(500); await page.addScriptTag({ path: AXE! }); return page.evaluate(async () => { const r = await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }); return r.violations.filter((v: any) => v.impact === "serious" || v.impact === "critical").map((v: any) => `${v.id}: ${v.nodes.slice(0, 2).map((n: any) => n.target.join(" ")).join(" | ")}`); }); };

for (const lang of ["en", "ar"] as const) for (const w of [360, 1280]) {
  test(`relay screen ${lang} ${w}px: renders, RTL right, no overflow, axe clean, dialogs clean`, async ({ page }) => {
    expect(AXE, "axe-core installed").toBeTruthy();
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: w, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" }); // axe must not measure a fade-in mid-animation
    await open(page, ["ops_admin"], lang, []);
    await expect(page.getByTestId("rx-relay-page")).toBeVisible();
    await expect(page.getByTestId("rx-relay-row")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.getAttribute("dir"))).toBe(lang === "ar" ? "rtl" : "ltr");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), "no horizontal overflow").toBe(true);
    expect(await axeSerious(page)).toEqual([]);
    await page.getByTestId("rx-bind-r1").click();
    await expect(page.getByTestId("rx-action-dialog")).toBeVisible();
    expect(await axeSerious(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("rx-action-dialog")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("bind: pharmacy, confirmation and note are all required, then the prescription leaves the attention list; dismiss needs a note", async ({ page }) => {
  const posts: { path: string; body: any }[] = [];
  await open(page, ["super_admin"], "en", [], posts);
  await page.getByTestId("rx-bind-r1").click();
  const go = page.getByTestId("rx-action-confirm");
  await expect(go).toBeDisabled();
  await page.getByTestId("rx-bind-pharmacy").selectOption("reg_2");
  await page.getByTestId("rx-bind-confirm").check();
  await expect(go).toBeDisabled();
  await page.getByTestId("rx-note").fill("Patient phoned, wants Beta");
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.getByTestId("rx-action-dialog")).toHaveCount(0);
  expect(posts).toEqual([{ path: "/bind", body: { clinicId: "cl_1", encounterId: "enc_1", registrationId: "reg_2", note: "Patient phoned, wants Beta" } }]);
  await expect(page.locator('[data-testid="rx-relay-row"][data-status="PARKED"]')).toHaveCount(0);
  await page.getByTestId("rx-dismiss-r2").click();
  await expect(page.getByTestId("rx-action-confirm")).toBeDisabled();
  await page.getByTestId("rx-note").fill("duplicate delivery");
  await page.getByTestId("rx-action-confirm").click();
  await expect.poll(() => posts.map((p) => p.path)).toEqual(["/bind", "/r2/dismiss"]);
  expect(posts[1]!.body).toEqual({ note: "duplicate delivery" });
});

test("role gate: a finance session sees the no-access page and no relay request is made; ops_admin and super_admin see the screen", async ({ page }) => {
  const asked: string[] = [];
  await open(page, ["finance"], "en", asked);
  await expect(page.getByTestId("no-access-page")).toBeVisible();
  expect(asked).toEqual([]);
});
