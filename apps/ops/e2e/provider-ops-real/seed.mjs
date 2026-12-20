// OB-15 / OB-21 real-stack seed (synthetic only). Everything goes through the API as a super admin, except two test fixtures written to the private
// database: the partner contact rows (an e-mail on a synthetic domain the mock messaging hub logs) and the risk inputs (there is no HTTP route for them:
// only Kiorly-held records set them). The ids land in test-results/provider-ops-real/seed.json for the spec.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SignJWT, importJWK } from "jose";
import pg from "pg";

const STATE = path.resolve("test-results/pay-control-real/.state/issuer-key.json");
const OUT = path.resolve("test-results/provider-ops-real");
const s = JSON.parse(readFileSync(STATE, "utf8"));
const key = await importJWK(s.privateJwk, "RS256");
const tok = (sub, roles) => new SignJWT({ kx_roles: roles, name: sub }).setProtectedHeader({ alg: "RS256", kid: "pcc-real" }).setIssuer(s.issuer).setAudience("kiorly-api").setSubject(sub).setIssuedAt().setExpirationTime("1h").sign(key);
const SA = "pops_seed_sa";
let n = 0;
async function call(method, p, body, who = SA, roles = ["super_admin", "ops_admin"], headers = {}) {
  const r = await fetch(`${s.api}/api/v1${p}`, { method, headers: { authorization: `Bearer ${await tok(who, roles)}`, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const b = await r.json().catch(() => null);
  if (r.status >= 400) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(b)}`);
  return b;
}
const db = new pg.Client({ connectionString: s.db.replace("?schema=public", "") }); await db.connect();

for (const k of ["kiorly.provider_ops_center", "kiorly.provider_provisioning", "kiorly.enterprise_onboarding"]) await call("PUT", `/admin/flags/${k}/gate`, { gateId: "DEV-TEST-FIXTURE-NOT-A-REAL-GATE", approver: "test fixture", approvedOn: new Date().toISOString(), documentUrl: "https://dev.invalid/test-fixture" });
const AGENTS = { pops_ui_doc_a: ["DOCUMENTS"], pops_ui_doc_b: ["DOCUMENTS"], pops_ui_risk_a: ["RISK_COMPLIANCE", "IDENTITY"], pops_ui_risk_b: ["RISK_COMPLIANCE", "IDENTITY"], pops_ui_tech: ["TECHNICAL"], pops_ui_comm: ["COMMERCIAL"] };
for (const [sub, skills] of Object.entries(AGENTS)) await call("PUT", `/admin/provider-ops/agents/${sub}`, { skills, maxOpen: 25 });

async function app(orgRef, o = {}, contact = true) {
  if (contact) await db.query(`INSERT INTO "PartnerConnection" (id, kind, "orgRef", name, "contactEmail", "statusTokenHash", status, "updatedAt") VALUES ($1, 'PHARMACY', $2, 'Synthetic provider', $3, 'h', 'SUBMITTED', now())`, [`pc_${orgRef}`, orgRef, `${orgRef}@example.test`]);
  const a = await call("POST", "/provider-applications", { orgRef, market: "EG", verticals: ["PHARMACY"], organizationType: "SINGLE_BRANCH", operatingMode: "KIOREX_MARKETPLACE", ...(contact ? { partnerConnectionId: `pc_${orgRef}` } : {}), ...o }, SA, undefined, { "idempotency-key": `pops-seed-${orgRef}-${++n}` });
  return a.applicationId;
}
const submit = (id) => call("POST", `/provider-applications/${id}/submit`);
const move = async (id, ...to) => { for (const x of to) await call("POST", `/provider-applications/${id}/transitions`, { to: x }); };
const evidence = (id, k, ref = `obj://synthetic/${k}`) => call("POST", `/provider-applications/${id}/tasks/${k}/evidence`, { evidenceRef: ref });
const DOCS = ["national_id", "commercial_registration", "tax_registration_card", "facility_licence", "bank_proof", "pharmacy_licence", "syndicate_card", "professional_licence"];

// missing documents (with a provider contact) and an outage signal on it
const docs = await app("org_pops_docs"); await submit(docs);
// identity mismatch and high risk (risk inputs are a Kiorly-held record: written as a fixture)
const risk = await app("org_pops_risk"); await submit(risk); for (const d of DOCS) await evidence(risk, d);
await db.query(`UPDATE "ProviderApplication" SET record = jsonb_set(record, '{riskSignals}', '["NAME_MISMATCH"]'::jsonb) WHERE id = $1`, [risk]);
// a failed verification
const verif = await app("org_pops_verify"); await submit(verif); for (const d of DOCS) await evidence(verif, d);
await call("POST", `/provider-applications/${verif}/tasks/national_id/decision`, { decision: "UNVERIFIED" });
// provisioning: one success, one fatal failure compensated (CLINIC + LAB)
const provOk = await app("org_pops_prov_ok"); await submit(provOk); await move(provOk, "AWAITING_MANUAL_REVIEW", "AWAITING_AGREEMENT", "PROVISIONING");
await call("POST", `/admin/provisioning/applications/${provOk}/start`, {});
const provBad = await app("org_pops_prov_bad", { verticals: ["CLINIC", "LAB"], organizationType: "MULTI_VERTICAL", operatingMode: "COMBINED" }); await submit(provBad); await move(provBad, "AWAITING_MANUAL_REVIEW", "AWAITING_AGREEMENT", "PROVISIONING");
await call("POST", `/admin/provisioning/applications/${provBad}/start`, { simulate: { step: "SETUP_PLAN", mode: "FATAL", times: 1, vertical: "LAB" } });
// enterprise parent with verified entity-level evidence (the UI test creates the enterprise onboarding itself)
const parent = await app("org_pops_group", { verticals: ["CLINIC"], organizationType: "MULTI_BRANCH", operatingMode: "COMBINED" }, false);
for (const k of ["commercial_registration", "tax_registration_card", "bank_proof"]) { await evidence(parent, k, `obj://synthetic/group/${k}`); await call("POST", `/provider-applications/${parent}/tasks/${k}/decision`, { decision: "VERIFIED", expiresOn: "2029-01-31" }); }
await evidence(parent, "commercial_registry_entry", "obj://synthetic/group/cr-entry"); await call("POST", `/provider-applications/${parent}/tasks/commercial_registry_entry/decision`, { decision: "VERIFIED" });

await call("POST", "/admin/provider-ops/sync", {});
const outage = await call("POST", "/admin/provider-ops/cases", { queue: "PROVIDER_OUTAGE", applicationId: docs, subjectKey: "EDA", reasonCodes: ["REGISTRY_TIMEOUT"] });
// one case far past its SLA (escalated to a super admin) so the inbox shows a breach
const { rows: [late] } = await db.query(`SELECT id FROM "ProviderOpsCase" WHERE "applicationId" = $1 AND queue = 'VERIFICATION_FAILURE'`, [verif]);
await db.query(`UPDATE "ProviderOpsCase" SET "createdAt" = now() - interval '5 days', "slaDueAt" = now() - interval '3 days' WHERE id = $1`, [late.id]);
await call("POST", "/admin/provider-ops/sweep", {});
await db.end();

const cases = await call("GET", "/admin/provider-ops/cases?status=ALL");
const caseOf = (appId, queue) => cases.find((c) => c.applicationId === appId && c.queue === queue)?.id;
mkdirSync(OUT, { recursive: true });
const out = { apps: { docs, risk, verif, provOk, provBad, parent }, cases: { missingDocs: caseOf(docs, "MISSING_DOCUMENTS"), highRisk: caseOf(risk, "HIGH_RISK"), identity: caseOf(risk, "IDENTITY_MISMATCH"), verification: late.id, provisioning: caseOf(provBad, "PROVISIONING_FAILURE"), outage: outage.id } };
for (const [k, v] of Object.entries(out.cases)) if (!v) throw new Error(`seed: no ${k} case`);
writeFileSync(path.join(OUT, "seed.json"), JSON.stringify(out, null, 1));
console.log(`[pops] seeded ${cases.length} cases`);
