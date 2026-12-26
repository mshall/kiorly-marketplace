// Private stack for the OB-19 onboarding funnel and OB-36 provider success browser journeys: a THROWAWAY database on a private Postgres, the fake Passport
// (apps/web/e2e/reliability/fake-passport.mjs, ops user), the Kiorly API from this checkout and the ops console dev server. SYNTHETIC data only.
// Gate rows are labelled E2E-FIXTURE (never a human approval). Never the shared dev database or ports 3000, 5173, 5175, 5433.
//   OBK_PG=postgresql://postgres:postgres@127.0.0.1:<private port> node e2e/onboarding-success/stack.mjs up | seed | down
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const opsDir = path.resolve(here, "../..");
const apiDir = path.resolve(opsDir, "../api");
const passport = path.resolve(opsDir, "../web/e2e/reliability/fake-passport.mjs");
const state = path.join(here, ".state");
const PG = process.env.OBK_PG ?? "postgresql://postgres:postgres@127.0.0.1:55741";
if (/:5433(\/|$)/.test(PG)) throw new Error("refusing the shared Postgres on 5433");
const DB = "kx_obk_e2e";
const URL_DB = `${PG}/${DB}?schema=public`;
export const PORTS = { passport: 4761, api: 4762, ops: 5196 };
const waitFor = async (url, ms = 150_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${url}`); };
const sql = async (db, q, v) => { const c = new pg.Client({ connectionString: `${PG}/${db}` }); await c.connect(); try { return await c.query(q, v); } finally { await c.end(); } };
mkdirSync(state, { recursive: true });
const stopAll = () => { for (const n of ["passport", "api", "ops"]) { const f = path.join(state, `${n}.pid`); if (existsSync(f)) { try { process.kill(-Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { /* gone */ } } } };
const start = (name, cmd, args, cwd, env = {}) => { const p = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, ...env } }); p.unref(); writeFileSync(path.join(state, `${name}.pid`), String(p.pid)); };

const H = 3600_000;
const STP = ["SUBMITTED", "AWAITING_VERIFICATION", "VERIFICATION_IN_PROGRESS", "AWAITING_AGREEMENT", "PROVISIONING", "AWAITING_READINESS", "READY_FOR_ACTIVATION", "ACTIVATED"];
const MANUAL = ["SUBMITTED", "AWAITING_MANUAL_REVIEW", "AWAITING_AGREEMENT", "PROVISIONING", "AWAITING_READINESS", "READY_FOR_ACTIVATION", "ACTIVATED"];
function record(i, path, o = {}) {
  const id = `pap_e2e_${i}`; const start = Date.now() - (o.ageDays ?? 30) * 24 * H; const at = (h) => new Date(start + h * H).toISOString();
  const history = [{ at: at(0), by: "ops", kind: "APPLICATION", to: "DRAFT", idempotencyKey: `c:${id}` }];
  let prev = "DRAFT"; path.forEach((s, k) => { history.push({ at: at((k + 1) * (o.stepH ?? 8)), by: "ops", kind: "APPLICATION", from: prev, to: s, idempotencyKey: `${id}:${k}` }); prev = s; });
  for (const f of o.fail ?? []) history.push({ at: at(10), by: "ops", kind: "TASK", taskKey: f, to: "REJECTED", idempotencyKey: `${id}:f:${f}` });
  return { applicationId: id, orgRef: `org_e2e_${i}`, countryCode: o.country ?? "EG", verticals: o.verticals ?? ["CLINIC"], organizationType: o.orgType ?? "SINGLE_BRANCH", operatingMode: "KIOREX_MARKETPLACE", workflowVersion: 1, policyVersion: "eg-2026.12",
    verificationMode: "PRODUCTION", status: prev, tasks: { licence: { key: "licence", kind: "DOCUMENT", mandatory: true, dependsOn: [], status: prev === "ACTIVATED" ? "VERIFIED" : "REQUIRED", evidenceRefs: [], capabilities: [], ...(prev === "ACTIVATED" ? { verifiedBy: { kind: "PERSON", ref: "ops", at: at(20) } } : {}) } },
    facts: { agreementsSigned: false, subscriptionReady: prev !== "ACTIVATED" || i % 3 !== 0, payReady: false, workspaceProvisioned: true, marketplaceEligible: false }, riskSignals: [], restrictedCapabilities: [], pendingCompensations: [],
    createdAt: at(0), lastActivityAt: history[history.length - 1].at, expiresAt: at(60 * 24), revision: path.length, appliedKeys: [], history };
}
async function seed() {
  await sql(DB, `DELETE FROM "ProviderApplication" WHERE id LIKE 'pap_e2e_%'`);
  await sql(DB, `DELETE FROM "PartnerConnection" WHERE id LIKE 'pc_e2e_%'`);
  await sql(DB, `DELETE FROM "ProviderSuccessNudge"`); await sql(DB, `DELETE FROM "ProviderSuccessSignal"`); await sql(DB, `DELETE FROM "ProviderSuccessPreference"`);
  const plan = [
    ...Array.from({ length: 6 }, (_, k) => [STP, { verticals: ["CLINIC"], stepH: 6 + k }]), ...Array.from({ length: 4 }, (_, k) => [MANUAL, { verticals: ["PHARMACY"], stepH: 10 + k, fail: ["pharmacy_licence"] }]),
    ...Array.from({ length: 3 }, () => [["SUBMITTED", "AWAITING_DOCUMENTS"], { verticals: ["LAB"], ageDays: 30 }]), ...Array.from({ length: 2 }, () => [[], { verticals: ["DENTAL"], ageDays: 25 }]),
    ...Array.from({ length: 2 }, () => [["AWAITING_SUBMISSION", "WITHDRAWN"], { verticals: ["RADIOLOGY"] }]), [["SUBMITTED", "AWAITING_MANUAL_REVIEW"], { verticals: ["CLINIC"], ageDays: 3, stepH: 1 }],
  ];
  for (const [i, [p, o]] of plan.entries()) {
    const r = record(i + 1, p, o);
    await sql(DB, `INSERT INTO "ProviderApplication" (id, "orgRef", "countryCode", "verticalsKey", status, "verificationMode", revision, record, "createdBy", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ops_seed',now())`, [r.applicationId, r.orgRef, r.countryCode, [...r.verticals].sort().join(","), r.status, r.verificationMode, r.revision, JSON.stringify(r)]);
  }
  const optIn = { whatsappOptIn: { number: "+201000000077", evidenceRef: "obj://synthetic/optin", recordedBy: "ops", recordedAt: new Date().toISOString() } };
  const conns = [
    ["pc_e2e_1", "CLINIC", "tn_e2e_nile", "Synthetic Nile Clinic", "عيادة النيل (تجريبية)", "LIVE", { steps: [{ key: "clinic_profile", status: "done" }, { key: "fees", status: "todo" }, { key: "doctor_availability", status: "todo" }, { key: "invite_receptionist", status: "todo" }] }],
    ["pc_e2e_2", "PHARMACY", "ph_e2e_delta", "Synthetic Delta Pharmacy", "صيدلية الدلتا (تجريبية)", "PAUSED", {}],
    ["pc_e2e_3", "LAB", "lab_e2e_cairo", "Synthetic Cairo Lab", "معمل القاهرة (تجريبي)", "LIVE", { steps: [{ key: "entitlement", status: "todo" }] }],
  ];
  for (const [id, kind, org, name, nameAr, status, readiness] of conns)
    await sql(DB, `INSERT INTO "PartnerConnection" (id, kind, "orgRef", name, "nameAr", "statusTokenHash", status, readiness, verification, "contactEmail", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'owner@example.test',now())`, [id, kind, org, name, nameAr, "h".repeat(64), status, JSON.stringify(readiness), JSON.stringify(optIn)]);
}

const cmd = process.argv[2];
if (cmd === "up") {
  stopAll(); await new Promise((r) => setTimeout(r, 1500));
  if (!(await sql("postgres", `SELECT 1 FROM pg_database WHERE datname='${DB}'`)).rowCount) await sql("postgres", `CREATE DATABASE ${DB}`);
  execFileSync("npx", ["prisma7", "migrate", "deploy"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  execFileSync("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  start("passport", process.execPath, [passport, String(PORTS.passport)], opsDir);
  const out = path.join(state, "api-dist");
  console.log("[obk] compiling API…");
  execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out, "--incremental", "false"], { cwd: apiDir, stdio: "inherit" });
  writeFileSync(path.join(out, "package.json"), '{"type":"commonjs"}');
  start("api", process.execPath, [path.join(out, "main.js")], apiDir, { NODE_ENV: "development", PORT: String(PORTS.api), DATABASE_URL: URL_DB, PUBLIC_BASE_URL: `http://localhost:${PORTS.api}`, OIDC_ISSUER: `http://localhost:${PORTS.passport}`, OIDC_AUDIENCE: "kiorly-api", VERTICALS_MODE: "mock", JOBS_ENABLED: "false", MESSAGING_MODE: "mock", PSP_MODE: "sandbox-fake", STORAGE_LOCAL_DIR: path.join(state, "vault"), ONBOARDING_METRICS_TOKEN: "e2e-onboarding-metrics-token-0123456789abcdef" });
  start("ops", "npx", ["vite", "--port", String(PORTS.ops), "--strictPort"], opsDir, { KIORLY_API_URL: `http://localhost:${PORTS.api}`, VITE_OIDC_AUTHORITY: `http://localhost:${PORTS.passport}` });
  await waitFor(`http://localhost:${PORTS.passport}/jwks`);
  await waitFor(`http://localhost:${PORTS.api}/api/v1/health/ready`);
  await seed();
  await waitFor(`http://localhost:${PORTS.ops}/`);
  console.log(`[obk] up: ops :${PORTS.ops}, API :${PORTS.api} (db ${DB}), fake Passport :${PORTS.passport}`);
} else if (cmd === "seed") { await seed(); console.log("[obk] reseeded"); }
else if (cmd === "down") { stopAll(); console.log(`[obk] down (database ${DB} kept)`); }
else { console.error("usage: node e2e/onboarding-success/stack.mjs up|seed|down"); process.exit(2); }
