// Kiorly Pay review data on the PRIVATE stack only (WS5, 4 Dec 2026). Run after private-stack.mjs up with KX_PAY_ORCHESTRATION=true and after seed.mjs.
// SYNTHETIC: one synthetic provider account, one marketplace merchant for a synthetic partner, payments, saved methods and refunds for the review patients.
// The control plane goes through the real maker-checker (two different super admins). No real provider, merchant, account or credential.
//   UI_PG=postgresql://postgres:postgres@127.0.0.1:55731 node e2e/ui-review/seed-pay.mjs
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT, importJWK } from "jose";

const here = path.dirname(fileURLToPath(import.meta.url));
const s = JSON.parse(readFileSync(path.join(here, ".state", "issuer-key.json"), "utf8"));
if (!process.env.UI_PG || /:5433\b/.test(process.env.UI_PG)) { console.error("UI_PG is required and must not be the shared :5433 server"); process.exit(2); }
const key = await importJWK(s.privateJwk, "RS256");
const tok = (sub, roles) => new SignJWT({ kx_roles: roles, "cognito:groups": roles, kx_role_assignments: [{ role: "super_admin", productScope: "*", countries: ["*"], verticals: ["*"] }] /* the provider service (Pay) scopes admin routes by market */, name: sub, phone_number: "+201000000900", acr: "urn:kiorly:acr:mfa", amr: ["mfa"], auth_time: Math.floor(Date.now() / 1000) }) /* the control plane needs a fresh MFA step-up (KA-10) */.setProtectedHeader({ alg: "RS256", kid: "ui-review" }).setIssuer(s.issuer).setAudience("kiorly-api").setSubject(sub).setIssuedAt().setExpirationTime("1h").sign(key);
const maker = { authorization: `Bearer ${await tok("ui_super_admin", ["super_admin", "ops_admin"])}`, "content-type": "application/json" };
const checker = { authorization: `Bearer ${await tok("ui_ops_checker", ["super_admin", "ops_admin"])}`, "content-type": "application/json" };

const layers = { implemented: true, documented: true, countryAvailable: true, merchantEnabled: true, contractApproved: true, sandboxVerified: true, productionApproved: false, operational: true };
const doc = {
  schemaVersion: 1,
  legalEntities: [{ id: "le_ui", name: "Synthetic review entity", country: "EG" }],
  providers: [{ id: "synth", adapter: "synthetic", adapterVersion: "1.0.0", displayName: "Synthetic" }],
  providerAccounts: [{ id: "acct_synth_ui", providerId: "synth", legalEntityId: "le_ui", environment: "SIMULATED", lifecycle: "ACTIVE", countries: ["EG"], currencies: ["EGP"], operatingModels: ["MARKETPLACE"], ownership: "PLATFORM", priority: 1,
    secretRefs: { apiKey: "secret:/kiorly/test/synth-ui-api-key" }, capabilities: [{ capability: "HOSTED_CHECKOUT", methods: ["card", "wallet"], layers }] }],
  merchants: [
    // the fake Clinic's nurse listing (e2e/home/fake-kiorly-server.cts, clinicId cl_nurse): its booking deposits bind to the orchestrator under KX_PAY_MARKETPLACE_ORCHESTRATED
    { id: "m_kx_ui_nurse", tenantRef: "cl_nurse", product: "kiorex", country: "EG", operatingModel: "MARKETPLACE", status: "ACTIVE", kybStatus: "PROVIDER_MANAGED_PENDING", accounts: [{ providerAccountId: "acct_synth_ui", status: "ACTIVE" }] },
    { id: "m_kx_ui", tenantRef: "cl_ui_pay", product: "kiorex", country: "EG", operatingModel: "MARKETPLACE", status: "ACTIVE", kybStatus: "PROVIDER_MANAGED_PENDING", accounts: [{ providerAccountId: "acct_synth_ui", status: "ACTIVE" }] },
  ],
  countryProfiles: [{ country: "EG", currencies: ["EGP"], defaultCurrency: "EGP", settlementCurrencies: ["EGP"], methods: ["card", "wallet", "cash_reference"], timeZone: "Africa/Cairo", legalEntityIds: ["le_ui"], refundWindowDays: 180 }],
  routing: { label: "ui-review", defaultStrategy: "PRIORITY", rules: [] }, overrides: [], restrictions: [],
};
const prop = await fetch(`${s.api}/api/v1/admin/payments/control-plane/proposals`, { method: "POST", headers: maker, body: JSON.stringify({ doc, reason: "UI review fixture: synthetic provider only" }) });
const pv = await prop.json();
if (!prop.ok) { console.error("[pay] proposal refused", prop.status, JSON.stringify(pv).slice(0, 400)); process.exit(1); }
const ap = await fetch(`${s.api}/api/v1/admin/payments/control-plane/proposals/${pv.id}/approve`, { method: "POST", headers: checker });
console.log("[pay] control plane proposed", prop.status, "approved", ap.status, ap.ok ? "" : (await ap.text()).slice(0, 300));

const { Client } = await import("pg");
const db = new Client({ /* provider-owned tables: with the real provider they live in ITS database */ connectionString: `${process.env.UI_PG}/${process.env.UI_DB ?? "kx_ui_review"}${process.env.UI_REAL_PROVIDER_DIR ? "_provider" : ""}` }); await db.connect();
for (const lang of ["en", "ar"]) for (const vp of ["desktop", "phone"]) {
  const sub = `ui_pay_${lang}_${vp}`, tag = `${lang}_${vp}`;
  // idempotent: existing rows are kept (payment attempts are append-only, so payments are never deleted or reset)
  const intent = (id, o) => db.query(`INSERT INTO "PaymentIntent" (id, sub, "clinicId", "merchantId", "operatingModel", product, "productRef", "orderRef", "amountMinor", currency, psp, purpose, status, "captureMode", "refundedMinor", "updatedAt") VALUES ($1,$2,'cl_ui_pay','m_kx_ui','MARKETPLACE','kiorex',$3,$3,$4,'EGP','unrouted','ORCHESTRATED',$5,'AUTO',$6,now()) ON CONFLICT (id) DO NOTHING`, [id, sub, o.ref, o.amount, o.status, o.refunded ?? 0]);
  await intent(`pay_ui_${tag}_ref`, { ref: "PHARMACY_ORDER:kx_ph_ui_1", amount: 42000, status: "PARTIALLY_REFUNDED", refunded: 12000 });
  await db.query(`INSERT INTO "Refund" (id, "paymentId", "amountMinor", reason, status, "idempotencyKey", "createdAt") VALUES ($1,$2,7000,'ui review','REQUESTED',$3, now() - interval '1 hour') ON CONFLICT (id) DO NOTHING`, [`rf_ui_${tag}_1`, `pay_ui_${tag}_ref`, `rf-ui-${tag}-1`]);
  await db.query(`INSERT INTO "Refund" (id, "paymentId", "amountMinor", reason, status, "idempotencyKey", "createdAt", "settledAt") VALUES ($1,$2,5000,'ui review','SETTLED',$3, now() - interval '2 days', now() - interval '1 day') ON CONFLICT (id) DO NOTHING`, [`rf_ui_${tag}_2`, `pay_ui_${tag}_ref`, `rf-ui-${tag}-2`]);
  await db.query(`INSERT INTO "PaymentMethodToken" (id, "ownerKind", "ownerRef", "providerAccountId", "providerTokenRef", "methodFamily", brand, last4, "expMonth", "expYear") VALUES ($1,'PATIENT',$2,'acct_synth_ui',$3,'card','VISA','4242',12,2030) ON CONFLICT (id) DO NOTHING`, [`pmt_ui_${tag}`, sub, `syn_token_ui_${tag}`]);
}
await db.end();
console.log("[pay] synthetic payments, refunds and saved methods seeded");
