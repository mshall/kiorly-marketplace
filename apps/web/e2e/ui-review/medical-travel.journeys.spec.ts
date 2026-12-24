// Medical travel screens in a real browser, Arabic (RTL) and English, desktop and phone width. Synthetic data on the private stack only.
// UI_PG=… node e2e/ui-review/private-stack.mjs up && npx playwright test -c playwright.ui.config.ts medical-travel
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { SignJWT, importJWK } from "jose";
import { signInAs, stack, token } from "./session";

const require = createRequire(import.meta.url);
const { Client } = require("pg") as typeof import("pg");
const shots = process.env.UI_SHOTS ?? "test-results/medical-travel";
const MT = "/api/v1/medical-travel";
const SC = "/api/v1/surgical-care/discovery";
const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

type Who = { sub: string; roles?: string[] };
const PATIENT: Who = { sub: "mt_patient" };
const OPS: Who = { sub: "mt_ops", roles: ["super_admin", "ops_admin"] };
const HOSPITAL: Who = { sub: "mt_hospital", roles: ["hospital_partner"] };
const SURGEON: Who = { sub: "mt_surgeon", roles: ["clinician"] };
const OWNER: Who = { sub: "mt_owner" };
const DRIVER: Who = { sub: "mt_driver" };

async function bearer(w: Who) {
  if (w !== OPS) return token(w.sub, { roles: w.roles });
  const s = stack();
  return new SignJWT({ kx_roles: w.roles, "cognito:groups": ["super_admin", "ops_admin"], kx_role_assignments: [{ role: "super_admin", productScope: "*", countries: ["*"], verticals: ["*"] }], /* the provider service scopes admin routes by market */ acr: "urn:kiorly:acr:mfa", amr: ["mfa"], auth_time: Math.floor(Date.now() / 1000) })
    .setProtectedHeader({ alg: "RS256", kid: "ui-review" }).setIssuer(s.issuer).setAudience("kiorly-api").setSubject(w.sub).setIssuedAt().setExpirationTime("1h")
    .sign(await importJWK(s.privateJwk, "RS256"));
}

let api: APIRequestContext;
async function call(w: Who, method: "post" | "put" | "patch" | "get", url: string, data?: object) {
  const res = await api[method](`${stack().api}${url}`, { headers: { authorization: `Bearer ${await bearer(w)}` }, data });
  if (!res.ok()) throw new Error(`${method} ${url} -> ${res.status()} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function seed() {
  // Table ownership (apps/api/boundaries/table-database-map.json): the Registry* tables belong to the provider (its own database when the REAL provider runs), SurgicalProcedure to the marketplace.
  const dbName = process.env.UI_DB ?? "kx_ui_review";
  const db = new Client({ connectionString: `${process.env.UI_PG}/${dbName}` });
  const reg = process.env.UI_REAL_PROVIDER_DIR ? new Client({ connectionString: `${process.env.UI_PG}/${dbName}_provider` }) : db;
  await db.connect(); if (reg !== db) await reg.connect();
  const done = await reg.query(`SELECT 1 FROM "RegistryFacility" WHERE id = 'mt_fac'`);
  if (done.rowCount) { await db.end(); if (reg !== db) await reg.end(); return; }
  for (const w of [PATIENT]) await call(w, "put", "/api/v1/me/profile", { nameEn: "Synthetic Person", dateOfBirth: "1980-01-01", gender: "FEMALE" });
  for (const key of ["kiorly.surgical_care", "kiorly.surgical_travel", "kiorly.revenue_assurance"]) await call(OPS, "put", `/api/v1/admin/flags/${key}/gate`, { gateId: "UI-REVIEW-GATE", approver: "ui review", approvedOn: "2027-01-01", documentUrl: "https://example.test/fixture" });
  await reg.query(`INSERT INTO "RegistryFacility" (id, market, kind, "nameEn", "nameAr", "licenceAuthority", "licenceNumber", "procedureCapabilities", status, "createdBy", "verifiedBy", "updatedAt")
    VALUES ('mt_fac','EG','HOSPITAL','Synthetic Nile Hospital','مستشفى النيل التجريبي','SYN','mt_fac','{proc_mt_knee}','VERIFIED','seed','seed2', now())`);
  await reg.query(`INSERT INTO "RegistryPractitioner" (id, "accountSub", market, "nameEn", "nameAr", specialty, "licenceAuthority", "licenceNumber", status, "createdBy", "verifiedBy", "updatedAt")
    VALUES ('mt_prac','mt_surgeon','EG','Dr. Synthetic Surgeon','د. جراح تجريبي','ORTHOPAEDICS','SYN','mt_surgeon','VERIFIED','seed','seed2', now())`);
  await reg.query(`INSERT INTO "RegistryAffiliation" (id, "practitionerId", "facilityId", status, "requestedBy", "decidedBy", "updatedAt") VALUES ('mt_aff','mt_prac','mt_fac','ACTIVE','seed','seed2', now())`);
  await reg.query(`INSERT INTO "RegistryPrivilege" (id, "affiliationId", "procedureId", "grantedBy", "evidenceRef", "updatedAt") VALUES ('mt_priv','mt_aff','proc_mt_knee','seed2','syn', now())`);
  await db.query(`INSERT INTO "SurgicalProcedure" (id, "procedureId", specialty, "nameEn", "nameAr", "publicationStatus", "marketsEnabled", "categoryApprovedByMarket", "clinicalReviewBy", "clinicalReviewedAt", "updatedAt")
    VALUES ('mt_proc','proc_mt_knee','ORTHOPAEDICS','Knee arthroscopy','منظار الركبة','PUBLISHED','{EG}','{"EG":true}','seed', now(), now())`);
  await db.end(); if (reg !== db) await reg.end();
  await call(OPS, "post", "/api/v1/surgical-care/ops/scopes", { sub: HOSPITAL.sub, kind: "FACILITY", ref: "mt_fac" });
  await call(HOSPITAL, "put", `${SC}/facilities/mt_fac/offers`, { practitionerId: "mt_prac", procedureId: "proc_mt_knee", market: "EG", currency: "EGP", priceFromMinor: 9_000_000 });
  await call(PATIENT, "post", `${SC}/bookings`, { practitionerId: "mt_prac", facilityId: "mt_fac", procedureId: "proc_mt_knee", market: "EG" });

  const a = (await call(OWNER, "post", `${MT}/agencies`, { country: "EG", legalName: "Synthetic Travel LLC", nameEn: "Synthetic Travel", nameAr: "رحلات تجريبية", licenceAuthority: "SYN-TOURISM", licenceNumber: "T-1", licenceValidTo: "2999-01-01", insuranceEvidenceRef: "ins-1", languages: ["ar", "en"], destinations: ["EG"], services: ["TRANSPORT"], supportContact: "+20000000000", operatingMode: "MARKETPLACE" })).id as string;
  const base = `${MT}/agencies/${a}`;
  await call(OWNER, "post", `${base}/submit`);
  await call(OPS, "post", `${MT}/review/agencies/${a}`, { decision: "APPROVED", reason: "verified", agreementRef: "kx-agr-1" });
  const fa = (await call(OWNER, "post", `${base}/agreements`, { counterpartyKind: "FACILITY", counterpartyId: "mt_fac", validFrom: later(-1) })).id;
  await call(HOSPITAL, "post", `${MT}/facilities/mt_fac/agreements/${fa}/decision`, { decision: "ACTIVE" });
  const pa = (await call(OWNER, "post", `${base}/agreements`, { counterpartyKind: "PRACTITIONER", counterpartyId: "mt_prac", validFrom: later(-1) })).id;
  await call(SURGEON, "post", `${MT}/practitioner/agreements/${pa}/decision`, { decision: "ACTIVE" });
  const pkg = (await call(OWNER, "post", `${base}/packages`, { procedureId: "proc_mt_knee", titleEn: "Knee arthroscopy package", titleAr: "باقة منظار الركبة", currency: "EGP", options: [{ practitionerId: "mt_prac", facilityId: "mt_fac" }], components: [
    { componentId: "surg", kind: "PROCEDURE", description: "Procedure", responsibleKind: "FACILITY", responsibleRef: "mt_fac", inclusion: "INCLUDED", unitPriceMinor: 10_000_000, internalCostMinor: 7_000_000 },
    { componentId: "car", kind: "TRANSPORT", description: "Airport transfer", responsibleKind: "AGENCY", inclusion: "INCLUDED", unitPriceMinor: 500_000, internalCostMinor: 300_000 },
  ], priceValidTo: later(60), cancellationTerms: "Free up to 7 days before", refundTerms: "Full refund up to 7 days before" })).id;
  await call(OWNER, "post", `${base}/packages/${pkg}/submit`);
  await call(OPS, "post", `${MT}/review/packages/${pkg}`, { decision: "PUBLISHED" });
  const [inquiry] = await call(PATIENT, "post", `${MT}/inquiries`, { agencyIds: [a], procedureId: "proc_mt_knee", packageId: pkg, sourceCountry: "SA" });
  const q = await call(OWNER, "post", `${base}/inquiries/${inquiry.id}/quotations`, { practitionerId: "mt_prac", facilityId: "mt_fac", currency: "EGP", lines: [{ description: "Package", kind: "PROCEDURE", responsibleKind: "AGENCY", quantity: 1, unitPriceMinor: 10_500_000 }], validUntil: later(10), cancellationTerms: "x", refundTerms: "y" });
  await call(PATIENT, "post", `${MT}/quotations/${q.id}/accept`);
  await call(OWNER, "put", `${base}/members`, { sub: DRIVER.sub, role: "DRIVER" });
  await call(OWNER, "post", `${base}/leads`, { name: "Direct Traveller", phone: "+4917000000001" });
  const hotel = (await call(OWNER, "post", `${base}/suppliers`, { kind: "HOTEL", name: "Synthetic Inn" })).id;
  await call(OWNER, "post", `${base}/suppliers/${hotel}/contracts`, { serviceScope: "rooms", validFrom: later(-1), rates: [{ key: "std", label: "Standard", unitPriceMinor: 90_000, currency: "EGP" }] });
  const trip = (await call(OWNER, "post", `${base}/trips`, { travellerName: "Direct Traveller" })).id;
  await call(OWNER, "post", `${base}/trips/${trip}/accommodation`, { supplierId: hotel, roomCategory: "Standard", checkIn: later(5), checkOut: later(8), rateMinor: 90_000 });
  await call(OWNER, "post", `${base}/trips/${trip}/items`, { responsibleKind: "AGENCY", kind: "ARRIVAL", title: "Arrival CAI", startsAt: later(5) });
  const vehicle = (await call(OWNER, "post", `${base}/vehicles`, { plate: "SYN-1", category: "SEDAN", capacity: 3 })).id;
  const drv = (await call(OWNER, "post", `${base}/drivers`, { name: "Synthetic Driver", sub: DRIVER.sub })).id;
  await call(OWNER, "put", `${base}/portal`, { slug: "synthetic-travel", published: true, headlineEn: "Care and travel, arranged", headlineAr: "العلاج والسفر بترتيب واحد", aboutEn: "A synthetic company for review.", aboutAr: "شركة تجريبية للمراجعة." });
  await call(OWNER, "post", `${base}/shifts`, { sub: OWNER.sub, startsAt: later(1), endsAt: later(1.3) });
  await call(OWNER, "post", `${base}/api-keys`, { name: "CRM", scopes: ["leads:write"] });
  const mine = await call(PATIENT, "get", `${MT}/trips`);
  await call(OWNER, "patch", `${base}/trips/${mine[0].id}`, { status: "COMPLETED" });
  const coordTrip = await call(PATIENT, "get", `${MT}/trips`);
  await call(OWNER, "post", `${base}/trips/${trip}/coordinations`, { product: "LAB", providerOrgRef: "org_synthetic_lab", service: "LAB_TEST" }).catch(() => undefined);
  if (coordTrip[0]) await call(OWNER, "post", `${base}/trips/${coordTrip[0].id}/coordinations`, { product: "LAB", providerOrgRef: "org_synthetic_lab", service: "LAB_TEST" }).catch(() => undefined);
  await call(OWNER, "post", `${base}/trips/${trip}/dispatch`, { kind: "AIRPORT_PICKUP", pickup: "CAI Terminal 2", dropoff: "Synthetic Inn", startsAt: later(5), endsAt: later(5.1), vehicleId: vehicle, driverId: drv });
}

test.beforeAll(async ({ playwright }) => { api = await playwright.request.newContext(); await seed(); });
test.afterAll(async () => { await api.dispose(); });

const SCREENS: Array<{ name: string; path: string; as: Who; testId?: string; tabs?: boolean }> = [
  { name: "discover", path: "/surgical-care/discover", as: PATIENT },
  { name: "patient", path: "/medical-travel", as: PATIENT, tabs: true },
  { name: "agency", path: "/medical-travel/agency", as: OWNER, tabs: true },
  { name: "driver", path: "/medical-travel/agency", as: DRIVER },
  { name: "review", path: "/medical-travel/review", as: OPS },
  { name: "portal", path: "/medical-travel/p/synthetic-travel", as: PATIENT },
  { name: "hospital", path: "/surgical-care/partners/hospital", as: HOSPITAL },
];

/** The innermost elements that stick out of the page, so a failure names its cause. */
const widest = (page: Page) => page.evaluate(() => {
  const w = document.documentElement.clientWidth;
  const out = [...document.querySelectorAll("body *")].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > w + 1 || b.left < -1); });
  return out.filter((e) => !out.some((o) => o !== e && e.contains(o))).slice(0, 3).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute("class") ?? ""} ${(e.textContent ?? "").slice(0, 30)} w=${Math.round(e.getBoundingClientRect().width)}`).join(" | ");
});

/** What a reviewer would call broken: sideways scrolling, raw translation keys, an error line, wrong direction. */
async function check(page: Page, lang: "ar" | "en", name: string, problems: string[]) {
  await page.waitForLoadState("networkidle");
  // entrance animations and loading skeletons move things sideways for a moment: measure the page at rest
  await page.waitForFunction(() => !document.querySelector(".kx-skeleton") && document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity));
  const r = await page.evaluate(() => {
    const d = document.documentElement;
    const text = document.querySelector("main")?.innerText ?? document.body.innerText;
    return { dir: d.dir, overflow: d.scrollWidth - d.clientWidth, keys: text.match(/\bmt\.[A-Za-z_.]+/g) ?? [], codes: text.match(/\b[A-Z]{3,}_[A-Z_]{2,}\b/g) ?? [], errors: [...document.querySelectorAll('[data-testid="mt-error"]')].map((e) => e.textContent) };
  });
  if (r.dir !== (lang === "ar" ? "rtl" : "ltr")) problems.push(`${name}: dir=${r.dir}`);
  if (r.overflow > 1) problems.push(`${name}: scrolls sideways by ${r.overflow}px (${await widest(page)})`);
  for (const [what, list] of [["raw keys", r.keys], ["raw codes", r.codes], ["errors", r.errors]] as const) if (list.length) problems.push(`${name}: ${what} ${[...new Set(list)].join(", ")}`);
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

for (const lang of ["ar", "en"] as const) for (const [size, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
  test(`medical travel screens ${lang} ${size}`, async ({ browser }) => {
    const problems: string[] = [];
    for (const s of SCREENS) {
      const context = await browser.newContext({ viewport, storageState: "./e2e/consent-seed.json" });
      const page = await context.newPage();
      page.on("pageerror", (e) => problems.push(`${s.name}: page error ${e.message}`));
      await signInAs(page, s.as.sub, { roles: s.as.roles });
      await page.goto(`${stack().web}/${lang}${s.path}`);
      await page.locator("main").first().waitFor();
      await check(page, lang, `${lang}-${size}-${s.name}`, problems);
      const tabs = page.getByRole("tab");
      if (s.tabs) {
        for (let i = 1; i < (await tabs.count()); i++) { await tabs.nth(i).click(); await check(page, lang, `${lang}-${size}-${s.name}-tab${i}`, problems); }
      }
      if (s.name === "agency") { // the trip panel holds the provider requests
        await tabs.nth(5).click();
        await page.getByTestId("mt-trip").first().click();
        await check(page, lang, `${lang}-${size}-agency-trip`, problems);
      }
      await context.close();
    }
    expect(problems).toEqual([]);
  });
}
