// Private stack for the patient-reliability browser journeys: a THROWAWAY database on a private Postgres, the fake Passport (fake-passport.mjs, with an ops user),
// the Kiorly API from this checkout (mock vertical products), the patient web and the ops console dev servers. The launch-locked flags are effective here only through
// clearly labelled E2E-FIXTURE gate rows in that database (never a human approval). SYNTHETIC data only. Never the shared dev database or ports 3000, 5173, 5175, 5433.
//   REL_PG=postgresql://postgres:postgres@127.0.0.1:55741 node e2e/reliability/stack.mjs up | down
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, "../..");
const apiDir = path.resolve(webDir, "../api");
const opsDir = path.resolve(webDir, "../ops");
const state = path.join(here, ".state");
const PG = process.env.REL_PG ?? "postgresql://postgres:postgres@127.0.0.1:55741";
if (/:5433(\/|$)/.test(PG)) throw new Error("refusing the shared Postgres on 5433");
const DB = "kx_rel_e2e";
const URL_DB = `${PG}/${DB}?schema=public`;
export const PORTS = { passport: 4751, api: 4752, web: 5194, ops: 5195 };
const waitFor = async (url, ms = 150_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${url}`); };
const sql = async (db, q, v) => { const c = new pg.Client({ connectionString: `${PG}/${db}` }); await c.connect(); try { return await c.query(q, v); } finally { await c.end(); } };
mkdirSync(state, { recursive: true });
const stopAll = () => { for (const n of ["passport", "api", "web", "ops"]) { const f = path.join(state, `${n}.pid`); if (existsSync(f)) { try { process.kill(-Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { /* gone */ } } } };
const start = (name, cmd, args, cwd, env = {}) => { const p = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, ...env } }); p.unref(); writeFileSync(path.join(state, `${name}.pid`), String(p.pid)); };

const DAY = 86400_000;
/** The synthetic history: four attended visits at three providers, one dental no-show, one settled payment; an active home-nursing booking for the provider view. */
async function seed() {
  const sub = "sub_rel_patient";
  await sql(DB, `DELETE FROM "ReliabilityDispute" WHERE sub = $1`, [sub]);
  await sql(DB, `DELETE FROM "ReliabilityFact" WHERE sub = $1`, [sub]);
  await sql(DB, `DELETE FROM "VerticalBooking" WHERE id LIKE 'kx_vb_rel_%'`);
  const vb = [
    ["kx_vb_rel_1", "PHYSIO", null, "mock-physio-1", "Demo Physiotherapy Centre", 12, "ATTENDED"],
    ["kx_vb_rel_2", "PHYSIO", null, "mock-physio-1", "Demo Physiotherapy Centre", 26, "ATTENDED"],
    ["kx_vb_rel_3", "DENTAL", "pr_dental_mock", "mock-dental-1", "Demo Dental Clinic", 40, "NO_SHOW"],
    ["kx_vb_rel_4", "NURSE", null, "mock-nurse-1", "Demo Home Nursing", 63, "ATTENDED"],
    ["kx_vb_rel_5", "DENTAL", "pr_dental_mock", "mock-dental-1", "Demo Dental Clinic", 95, "ATTENDED"],
  ];
  for (const [id, product, reg, org, name, daysAgo, kind] of vb) {
    const at = new Date(Date.now() - daysAgo * DAY);
    await sql(DB, `INSERT INTO "VerticalBooking" (id, sub, product, "registrationId", "orgRef", "providerName", "serviceRef", "serviceName", "startsAt", "endsAt", "holdRef", "holdId", status, "expiresAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,'svc','Visit',$7,$7,$1,$1,'CONFIRMED',$7,now())`, [id, sub, product, reg, org, name, at]);
    const exp = new Date(at.getTime()); exp.setUTCMonth(exp.getUTCMonth() + 12);
    await sql(DB, `INSERT INTO "ReliabilityFact" (id, sub, "providerKey", "providerType", "sourceType", "sourceRef", kind, "occurredAt", "expiresAt", "updatedAt") VALUES ($1,$2,$3,$4,'VERTICAL_BOOKING',$5,$6,$7,$8,now())`, [`kx_rf_${id}`, sub, `${product}:${reg ?? "-"}:${org}`, product, id, kind, at, exp]);
    if (id === "kx_vb_rel_2") await sql(DB, `INSERT INTO "ReliabilityFact" (id, sub, "providerKey", "providerType", "sourceType", "sourceRef", kind, "occurredAt", "expiresAt", "updatedAt") VALUES ($1,$2,$3,$4,'VERTICAL_BOOKING',$5,'PAYMENT_SETTLED',$6,$7,now())`, [`kx_rf_${id}_pay`, sub, `${product}:-:${org}`, product, id, at, exp]);
  }
  const soon = new Date(Date.now() + 2 * DAY);
  await sql(DB, `INSERT INTO "VerticalBooking" (id, sub, product, "registrationId", "orgRef", "providerName", "serviceRef", "serviceName", "startsAt", "endsAt", "holdRef", "holdId", status, "expiresAt", "bookingRef", "updatedAt") VALUES ('kx_vb_rel_active',$1,'NURSE',NULL,'mock-nurse-1','Demo Home Nursing','svc','Home visit',$2,$2,'kx_vb_rel_active','hold_rel_active','CONFIRMED',$2,'bk_rel_active',now())`, [sub, soon]);
  await sql(DB, `DELETE FROM "ConductReport" WHERE id = 'kx_cr_rel_demo'`);
  await sql(DB, `INSERT INTO "ConductReport" (id, sub, "providerKey", "bookingRef", category, note) VALUES ('kx_cr_rel_demo','sub_rel_other','CLINIC:-:tn_demo','kx_bk_demo','VERBAL_ABUSE','Shouted at the receptionist when the visit was moved')`);
}

const cmd = process.argv[2];
if (cmd === "up") {
  stopAll(); await new Promise((r) => setTimeout(r, 1500));
  if (!(await sql("postgres", `SELECT 1 FROM pg_database WHERE datname='${DB}'`)).rowCount) await sql("postgres", `CREATE DATABASE ${DB}`);
  execFileSync("npx", ["prisma7", "migrate", "deploy"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  execFileSync("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  start("passport", process.execPath, [path.join(here, "fake-passport.mjs"), String(PORTS.passport)], webDir);
  const out = path.join(state, "api-dist");
  console.log("[rel] compiling API…");
  execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out, "--incremental", "false"], { cwd: apiDir, stdio: "inherit" });
  writeFileSync(path.join(out, "package.json"), '{"type":"commonjs"}');
  start("api", process.execPath, [path.join(out, "main.js")], apiDir, { NODE_ENV: "development", PORT: String(PORTS.api), DATABASE_URL: URL_DB, PUBLIC_BASE_URL: `http://localhost:${PORTS.api}`, OIDC_ISSUER: `http://localhost:${PORTS.passport}`, OIDC_AUDIENCE: "kiorly-api", VERTICALS_MODE: "mock", JOBS_ENABLED: "false", MESSAGING_MODE: "mock", PSP_MODE: "sandbox-fake", STORAGE_LOCAL_DIR: path.join(state, "vault") });
  start("web", "npx", ["vite", "--port", String(PORTS.web), "--strictPort"], webDir, { KIORLY_API_URL: `http://localhost:${PORTS.api}`, VITE_OIDC_AUTHORITY: `http://localhost:${PORTS.passport}` });
  start("ops", "npx", ["vite", "--port", String(PORTS.ops), "--strictPort"], opsDir, { KIORLY_API_URL: `http://localhost:${PORTS.api}`, VITE_OIDC_AUTHORITY: `http://localhost:${PORTS.passport}` });
  await waitFor(`http://localhost:${PORTS.passport}/jwks`);
  await waitFor(`http://localhost:${PORTS.api}/api/v1/health/ready`);
  // the app seeds the flag catalogue at start-up; the gate rows go in afterwards (E2E fixture, not a human approval)
  for (const key of ["kiorly.patient_reliability", "kiorly.valued_patient_badge"]) await sql(DB, `INSERT INTO "FlagGateEvidence" ("flagKey","gateId","approver","approvedOn","documentUrl","recordedBy") VALUES ($1,'GREL1','e2e fixture (not a human approval)',now(),'https://dev.invalid/e2e-fixture','E2E_FIXTURE') ON CONFLICT ("flagKey","gateId") DO NOTHING`, [key]);
  await seed();
  await waitFor(`http://localhost:${PORTS.web}/`);
  await waitFor(`http://localhost:${PORTS.ops}/`);
  console.log(`[rel] up: web :${PORTS.web}, ops :${PORTS.ops}, API :${PORTS.api} (db ${DB}), fake Passport :${PORTS.passport}`);
} else if (cmd === "seed") {
  await seed(); console.log("[rel] reseeded");
} else if (cmd === "down") {
  stopAll(); console.log(`[rel] down (database ${DB} kept)`);
} else { console.error("usage: node e2e/reliability/stack.mjs up|seed|down"); process.exit(2); }
