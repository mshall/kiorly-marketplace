import { expect, test, type Page, type Route } from "@playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Reference catalogues, Kiorly admin (ADR-063): the screen from import to second-admin approval, at 360 and 1280 px, English and Arabic RTL, light and dark, axe serious and critical = 0.
 * The API is a stateful fake (the real rules are proven by the platform integration tests); every row here is SYNTHETIC and labelled TEST.
 */
const PORT = Number(process.env.OPS_REFERENCE_E2E_PORT ?? 5291);
const HOST = `http://admin.kiorly.localhost:${PORT}`;
const AUTHORITY = `http://localhost:${PORT + 1}`;
const AXE = [process.env.AXE_CORE_PATH, path.resolve(process.cwd(), "../../node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
type FakeImport = Record<string, unknown> & { id: string; status: string; createdBy?: string };
type FakeItem = Record<string, unknown> & { nameEn: string };
type AxeViolation = { id: string; impact?: string | null; nodes: { target: string[] }[] };
type AxeApi = { run: (ctx: Document, opts: unknown) => Promise<{ violations: AxeViolation[] }> };
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const LOINC = "This material contains content from LOINC (http://loinc.org). LOINC is copyright (c) Regenstrief Institute, Inc. TEST COPY";

type Role = "super_1" | "super_2";
async function signIn(page: Page, sub: Role, lang: "en" | "ar" = "en", theme: "light" | "dark" = "light") {
  const access = `${b64({ alg: "none" })}.${b64({ sub, kx_roles: ["super_admin", "ops_admin"] })}.x`;
  const user = { access_token: access, id_token: access, token_type: "Bearer", scope: "openid profile", profile: { sub, name: sub }, expires_at: Math.floor(Date.now() / 1000) + 3600 };
  await page.addInitScript(([k, v, l, th]) => { sessionStorage.setItem(k!, v!); try { localStorage.setItem("kx-lang", l!); localStorage.setItem("kx-theme", th!); } catch { /* ignore */ } }, [`oidc.user:${AUTHORITY}:kiorly-ops`, JSON.stringify(user), lang, theme]);
}

/** A stateful fake of /api/v1/admin/reference-catalogues for ONE catalogue (DRUG_EG). */
function fakeApi(state: { sub: Role }) {
  const imports: FakeImport[] = []; const items: FakeItem[] = []; let seq = 0;
  const cat = () => ({ kind: "DRUG_EG", name: "Registered medicines (Egyptian Drug Authority)", nameAr: "المستحضرات الدوائية المسجلة", licenceCode: seq ? "EDA_WRITTEN_PERMISSION" : null, attributionText: "Source: EDA TEST", exportAllowed: false, snapshotSeq: seq, asOf: seq ? "2026-11-01" : null, sourceName: seq ? "TEST file" : null, sourceVersion: null, itemCount: items.length, pendingApprovals: imports.filter((i) => i.status === "PENDING_APPROVAL").length });
  const loinc = () => ({ kind: "LAB_LOINC", name: "Laboratory tests (LOINC)", nameAr: "الفحوص المعملية", licenceCode: null, attributionText: LOINC, exportAllowed: true, snapshotSeq: 0, asOf: null, sourceName: null, sourceVersion: null, itemCount: 0, pendingApprovals: 0 });
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const diffOf = () => ({ baseSnapshotSeq: seq, added: 3, changed: 0, unchanged: 0, reinstated: 0, withdrawn: 0, currentActive: items.length, largeRemoval: false, samples: { added: [{ code: "TEST-REG-1", name: "TEST BRAND 1" }], changed: [], withdrawn: [] } });
  return async (route: Route) => {
    const req = route.request(); const url = new URL(req.url()); const p = url.pathname.replace("/api/v1", ""); const m = req.method();
    if (p === "/admin/reference-catalogues" && m === "GET") return json(route, { catalogues: [cat(), loinc()], capabilities: { canImport: true, canApprove: true, you: state.sub }, loincNotice: LOINC });
    if (/\/facets$/.test(p)) return json(route, { form: ["TEST-FORM"], group: ["HUMAN"], lifecycle: ["VALID"] });
    if (/\/items$/.test(p)) { const q = url.searchParams.get("q"); const rows = items.filter((i) => !q || i.nameEn.toLowerCase().includes(q.toLowerCase())); return json(route, { catalogue: cat(), items: rows, nextCursor: null }); }
    if (/\/DRUG_EG\/imports$/.test(p) && m === "GET") return json(route, { items: imports });
    if (/\/LAB_LOINC\/imports$/.test(p) && m === "GET") return json(route, { items: [] });
    if (/\/DRUG_EG\/imports$/.test(p) && m === "POST") { const b = req.postDataJSON(); const i = { id: "rim_e2e0000000001", kind: "DRUG_EG", status: "DRAFT", mode: b.mode, restoreOfSeq: null, fileName: null, fileSha256: null, fileBytes: null, rowCount: 0, sourceName: b.sourceName, licenceCode: b.licenceCode, licenceEvidenceRef: b.licenceEvidenceRef, sourceAsOf: b.sourceAsOf, sourceVersion: null, note: null, errorCount: 0, warningCount: 0, warningsAcknowledged: false, mapping: null, distinctValues: null, diff: null, createdBy: state.sub, createdByEmail: `${state.sub}@example.com`, createdAt: new Date().toISOString(), submittedAt: null, decidedBy: null, decidedAt: null, decisionNote: null, appliedSnapshotSeq: null }; imports.unshift(i); return json(route, i, 201); }
    const im = /\/imports\/(rim_[a-z0-9]+)(\/(\w+))?$/.exec(p);
    if (im) {
      const imp = imports.find((x) => x.id === im[1]); const act = im[3];
      if (!imp) return json(route, { code: "IMPORT_NOT_FOUND" }, 404);
      if (m === "GET" && !act) return json(route, imp);
      if (m === "GET" && act === "issues") return json(route, { items: [{ id: 1, rowNo: 4, severity: "WARNING", code: "MISSING_GENERIC", message: "Generic name is empty" }], nextCursor: null });
      if (m === "PUT" && act === "file") { Object.assign(imp, { fileName: "TEST-drugs.csv", fileSha256: "a".repeat(64), fileBytes: 900, rowCount: 3, status: "VALIDATED", warningCount: 1, mapping: { _detected: { edaRegNo: "Reg No", tradeNameEn: "Trade Name" } }, distinctValues: { unmappedColumns: [{ value: "Notes", count: 0 }] }, diff: diffOf() }); return json(route, imp); }
      if (m === "POST" && act === "submit") { if (!req.postDataJSON()?.acknowledgeWarnings) return json(route, { code: "WARNINGS_NOT_ACKNOWLEDGED" }, 409); Object.assign(imp, { status: "PENDING_APPROVAL", submittedAt: new Date().toISOString() }); return json(route, imp); }
      if (m === "POST" && act === "approve") { if (imp.createdBy === state.sub) return json(route, { code: "TWO_PERSON_RULE" }, 403); seq += 1; for (const k of [1, 2, 3]) items.push({ itemKey: `TEST-REG-${k}`, version: 1, status: "ACTIVE", code: `TEST-REG-${k}`, nameEn: `TEST BRAND ${k}`, nameAr: "اختبار", subtitle: "TEST-GENERIC", form: "TEST-FORM", group: "HUMAN", lifecycle: "VALID", payload: { edaRegNo: `TEST-REG-${k}` }, snapshotSeq: seq, effectiveFrom: new Date().toISOString(), source: { name: "TEST file", asOf: "2026-11-01", licenceCode: "EDA_WRITTEN_PERMISSION", sourceVersion: null } }); Object.assign(imp, { status: "APPLIED", decidedBy: state.sub, appliedSnapshotSeq: seq }); return json(route, imp); }
      if (m === "POST" && act === "reject") { Object.assign(imp, { status: "REJECTED", decidedBy: state.sub, decisionNote: "no" }); return json(route, imp); }
    }
    return json(route, {});
  };
}

const axeSerious = async (page: Page) => { await page.mouse.move(0, 0); await page.waitForTimeout(400); await page.addScriptTag({ path: AXE! }); return page.evaluate(async () => { const r = await (window as unknown as { axe: AxeApi }).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }); return r.violations.filter((v: AxeViolation) => ["serious", "critical"].includes(v.impact ?? "")).map((v: AxeViolation) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`); }); };
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe("Reference catalogues: import to approval by a second super admin", () => {
  test.skip(!AXE, "axe-core not installed");
  for (const [w, label] of [[1280, "desktop 1280"], [360, "phone 360"]] as const) {
    test(`English, ${label}: empty list, new import, upload, comparison, send; the maker cannot approve; super_2 approves; items appear read-only`, async ({ page }) => {
      const state = { sub: "super_1" as Role }; const errors: string[] = []; page.on("pageerror", (e) => errors.push(String(e)));
      await page.setViewportSize({ width: w, height: 900 });
      await signIn(page, "super_1");
      await page.route((u) => u.pathname.startsWith("/api/"), fakeApi(state));
      await page.goto(`${HOST}/reference-catalogues`);
      // empty: licensing message, permission pending, export switched off, no table
      await expect(page.getByTestId("empty-state")).toContainText(/being licensed/i);
      await expect(page.getByTestId("prov-DRUG_EG")).toContainText(/permission pending/i);
      await expect(page.getByTestId("export-btn")).toBeDisabled();
      expect(await noOverflow(page)).toBe(true); expect(await axeSerious(page)).toEqual([]);
      // new import: evidence is required
      await page.getByTestId("tab-imports").click();
      await page.getByTestId("new-import").click();
      await expect(page.getByTestId("ni-create")).toBeDisabled();
      await page.getByTestId("ni-source").fill("TEST file (synthetic)"); await page.getByTestId("ni-asof").fill("2026-11-01"); await page.getByTestId("ni-licence").selectOption("EDA_WRITTEN_PERMISSION"); await page.getByTestId("ni-evidence").fill("TEST-LETTER-0001");
      expect(await axeSerious(page)).toEqual([]);
      await page.getByTestId("ni-create").click();
      await expect(page.getByTestId("import-dialog")).toBeVisible();
      // upload (the file content is irrelevant to the fake; the rules are tested on the API)
      await page.getByTestId("file-input").setInputFiles({ name: "TEST-drugs.csv", mimeType: "text/csv", buffer: Buffer.from("Reg No,Trade Name\nTEST-REG-1,TEST BRAND 1\n") });
      await page.getByTestId("file-upload").click();
      await expect(page.getByTestId("validation-report")).toContainText(/Errors: 0/);
      await expect(page.getByTestId("diff-added")).toContainText("3");
      expect(await noOverflow(page)).toBe(true); expect(await axeSerious(page)).toEqual([]);
      // the warning must be acknowledged, then submit
      await expect(page.getByTestId("submit-import")).toBeDisabled();
      await page.getByTestId("ack-warnings").check();
      await page.getByTestId("submit-import").click();
      await expect(page.getByTestId("awaiting-other")).toBeVisible();
      await expect(page.getByTestId("approve-import")).toHaveCount(0); // the maker never approves
      // second super admin
      state.sub = "super_2"; // the fake answers as the second admin from now on (its state, the import, is kept)
      await page.reload(); await page.getByTestId("tab-imports").click();
      await page.getByTestId("open-import-rim_e2e0000000001").click();
      await expect(page.getByTestId("awaiting-you")).toBeVisible();
      await page.getByTestId("approve-import").click();
      await expect(page.getByTestId("import-status")).toContainText(/applied/i);
      await page.keyboard.press("Escape");
      await page.getByTestId("tab-items").click();
      await expect(page.getByTestId("items-table")).toBeVisible();
      await expect(page.getByTestId("row-TEST-REG-1")).toContainText("TEST BRAND 1");
      await expect(page.getByTestId("prov-DRUG_EG")).toContainText(/EDA written permission/i);
      await expect(page.getByTestId("prov-DRUG_EG").getByTestId("as-of")).toContainText("2026-11-01");
      await expect(page.getByRole("button", { name: /edit|delete/i })).toHaveCount(0);
      expect(await noOverflow(page)).toBe(true); expect(await axeSerious(page)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  for (const [lang, theme] of [["ar", "light"], ["en", "dark"], ["ar", "dark"]] as const) {
    test(`${lang === "ar" ? "Arabic RTL" : "English"}, ${theme}: items, LOINC notice and import dialogs pass axe, no overflow at 360 and 1280`, async ({ page }) => {
      const state = { sub: "super_1" as Role };
      await signIn(page, "super_1", lang, theme);
      await page.route((u) => u.pathname.startsWith("/api/"), fakeApi(state));
      for (const w of [1280, 360]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(`${HOST}/reference-catalogues?kind=LAB_LOINC`);
        await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
        await expect(page.getByTestId("loinc-notice")).toContainText("This material contains content from LOINC");
        await expect(page.getByTestId("loinc-notice")).toHaveAttribute("aria-label", /.+/);
        expect(await noOverflow(page)).toBe(true); expect(await axeSerious(page)).toEqual([]);
        await page.getByTestId("tab-imports").click();
        await page.getByTestId("new-import").click();
        await expect(page.getByTestId("new-import-dialog")).toBeVisible();
        expect(await noOverflow(page)).toBe(true); expect(await axeSerious(page)).toEqual([]);
        await page.keyboard.press("Escape");
      }
    });
  }
});
