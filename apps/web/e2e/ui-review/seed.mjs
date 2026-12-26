// Review data on the PRIVATE stack only (private-stack.mjs): providers synced from the fake Clinic, and TEST-FIXTURE gate rows for the patient-facing
// launch-locked flags so every screen can be reviewed. Throwaway database; nothing here touches a shared or real environment.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT, importJWK } from "jose";

const here = path.dirname(fileURLToPath(import.meta.url));
const s = JSON.parse(readFileSync(path.join(here, ".state", "issuer-key.json"), "utf8"));
const key = await importJWK(s.privateJwk, "RS256");
const tok = (sub, roles) => new SignJWT({ kx_roles: roles, "cognito:groups": roles, kx_role_assignments: [{ role: "super_admin", productScope: "*", countries: ["*"], verticals: ["*"] }] /* the provider service scopes admin routes by market */, name: sub, phone_number: "+201000000900", acr: "urn:kiorly:acr:mfa", amr: ["mfa"], auth_time: Math.floor(Date.now() / 1000) }) /* admin routes need a fresh MFA step-up */.setProtectedHeader({ alg: "RS256", kid: "ui-review" }).setIssuer(s.issuer).setAudience("kiorly-api").setSubject(sub).setIssuedAt().setExpirationTime("1h").sign(key);
const admin = { authorization: `Bearer ${await tok("ui_super_admin", ["super_admin", "ops_admin"])}`, "content-type": "application/json" };
const FLAGS = ["kiorly.diagnostic_wallet", "kiorly.lab_bookings", "kiorly.lab_compare", "kiorly.lab_orders", "kiorly.pharmacy_orders", "kiorly.telemedicine", "kiorly.home_visits", "kiorly.category.nursing", "kiorly.category.physiotherapy", "kiorly.visit_tracking", "kiorly.record_vault", "kiorly.reviews", "kiorly.health_passport", "kiorly.family_accounts", "kiorly.pay_deposits", "growth.ssr_public_pages", "growth.seo_landing_pages", "growth.loyalty", "growth.patient_referral", "growth.rewards", "growth.corporate", "kiorly.radiology_bookings", "dental.patient_app"];
for (const f of FLAGS) {
  const r = await fetch(`${s.gateApi ?? s.api}/api/v1/admin/flags/${f}/gate`, { method: "PUT", headers: admin, body: JSON.stringify({ gateId: "UI-REVIEW-FIXTURE-NOT-A-REAL-GATE", approver: "ui review fixture (not a human approval)", approvedOn: "2027-01-01", documentUrl: "https://example.test/ui-review-fixture" }) });
  if (!r.ok) console.log(`gate ${f}: ${r.status} ${(await r.text()).slice(0, 120)}`);
}
// Home visits, physiotherapy and home nursing need the labelled DEV gates the API's own dev seed records (prisma/seed.ts: DEV-ONLY-NOT-A-REAL-GATE:<GATE>, never accepted in production). The flags live with the
// provider service, which has no dev seed, so they are recorded here through the admin route (the gateway sends flag writes to both services). Not a human approval; throwaway local stack only.
for (const [gate, keys] of [["GHV1", ["clinic.home_visits", "kiorly.home_visits"]], ["GHV2", ["clinic.home_visits", "kiorly.home_visits"]], ["GPR1", ["kiorly.category.physiotherapy"]]]) for (const f of keys) {
  const r = await fetch(`${s.gateApi ?? s.api}/api/v1/admin/flags/${f}/gate`, { method: "PUT", headers: admin, body: JSON.stringify({ gateId: `DEV-ONLY-NOT-A-REAL-GATE:${gate}`, approver: "ui review fixture (not a human approval)", approvedOn: "2027-01-01", documentUrl: "https://example.test/ui-review-fixture" }) });
  if (!r.ok) console.log(`dev gate ${gate} ${f}: ${r.status} ${(await r.text()).slice(0, 120)}`);
}
const sync = await fetch(`${s.api}/api/v1/admin/providers/sync?full=true`, { method: "POST", headers: admin });
console.log("[ui] gates recorded; provider sync", sync.status, (await sync.text()).slice(0, 160));

// Imaging (3 Dec 2026): pull the API's MOCK centres (no KX_IMAGING_HTTP_ENABLED here), verify one through maker-checker (two different ops users),
// and give the imaging journey's patients two SYNTHETIC referrals each, as the issuing clinic's RadiologyReferralIssued event would.
const checker = { authorization: `Bearer ${await tok("ui_ops_checker", ["super_admin", "ops_admin"])}`, "content-type": "application/json" };
const isync = await fetch(`${s.api}/api/v1/admin/imaging/facilities/sync`, { method: "POST", headers: admin });
const prop = await (await fetch(`${s.api}/api/v1/admin/imaging/facility-review/mock-rad-1/proposals`, { method: "POST", headers: admin, body: JSON.stringify({ action: "APPROVE" }) })).json();
const conf = await fetch(`${s.api}/api/v1/admin/imaging/facility-review/proposals/${prop.id}/confirm`, { method: "POST", headers: checker });
console.log("[ui] imaging sync", isync.status, "centre verification", conf.status, (await conf.text()).slice(0, 80));
if (process.env.UI_PG) {
  const { Client } = await import("pg");
  const db = new Client({ /* provider-owned tables: with the real provider they live in ITS database */ connectionString: `${process.env.UI_PG}/${process.env.UI_DB ?? "kx_ui_review"}${process.env.UI_REAL_PROVIDER_DIR ? "_provider" : ""}` }); await db.connect();
  const valid = new Date(Date.now() + 30 * 86400_000), issued = new Date();
  for (const lang of ["en", "ar"]) for (const vp of ["desktop", "phone"]) for (const [n, modality] of [["1", "CT"], ["2", "US"]]) {
    const sub = `ui_img_${lang}_${vp}`, rid = `rr_ui_${lang}_${vp}_${n}`;
    await db.query(`INSERT INTO "ImagingReferral" (id, "referralId", version, sub, "clinicId", modality, priority, "digestSha256", "validUntil", "issuedAt", "updatedAt") VALUES ($1,$2,1,$3,'cl_ui_review',$4,'ROUTINE',$5,$6,$7,now()) ON CONFLICT DO NOTHING`, [`kx_irf_${rid}`, rid, sub, modality, "b".repeat(64), valid, issued]);
  }
  await db.end(); console.log("[ui] imaging referrals seeded (synthetic)");
} else console.log("[ui] UI_PG not set: imaging referrals not seeded");
