// Private stack for the applicant portal browser journeys (OB-14, OB-35): a THROWAWAY database on a private Postgres, the fake Passport (fake-passport.mjs),
// the Kiorly API from this checkout with the mock vertical products (VERTICALS_MODE=mock) and the web dev server. Launch-locked Kiorly gates are recorded as
// clearly labelled E2E-FIXTURE rows in that database only (like apps/api/test/harness.ts). Never the shared dev database or ports 3000, 5173, 5175, 5433.
//   CARE_PG=postgresql://postgres:postgres@127.0.0.1:55731 node e2e/apply/stack.mjs up | down
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, "../..");
const apiDir = path.resolve(webDir, "../api");
const state = path.join(here, ".state");
const PG = process.env.CARE_PG ?? "postgresql://postgres:postgres@127.0.0.1:55731";
if (/:5433(\/|$)/.test(PG)) throw new Error("refusing the shared Postgres on 5433");
const DB = "kx_apply_e2e";
const URL_DB = `${PG}/${DB}?schema=public`;
export const PORTS = { passport: 4795, api: 4796, web: 5199, kiorly: 4797 };
const waitFor = async (url, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${url}`); };
const sql = async (db, q) => { const c = new pg.Client({ connectionString: `${PG}/${db}` }); await c.connect(); try { return await c.query(q); } finally { await c.end(); } };
mkdirSync(state, { recursive: true });
const stopAll = () => { for (const n of ["passport", "api", "web", "kiorly"]) { const f = path.join(state, `${n}.pid`); if (existsSync(f)) { try { process.kill(-Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { /* gone */ } } } };
const start = (name, cmd, args, cwd, env = {}) => { const p = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, ...env } }); p.unref(); writeFileSync(path.join(state, `${name}.pid`), String(p.pid)); };

const cmd = process.argv[2];
if (cmd === "up") {
  stopAll(); await new Promise((r) => setTimeout(r, 1500));
  if (!(await sql("postgres", `SELECT 1 FROM pg_database WHERE datname='${DB}'`)).rowCount) await sql("postgres", `CREATE DATABASE ${DB}`);
  execFileSync("npx", ["prisma7", "migrate", "deploy"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  execFileSync("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  for (const [key, ids] of [["dental.marketplace", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["dental.patient_app", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["kiorly.radiology_bookings", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["clinic.home_visits", ["GHV1", "GHV2"]], ["kiorly.home_visits", ["GHV1", "GHV2"]], ["kiorly.provider_applicant_portal", ["E2E-FIXTURE-NOT-A-REAL-GATE"]]]) {
    for (const g of ids) await sql(DB, `INSERT INTO "FlagGateEvidence" ("flagKey","gateId","approver","approvedOn","documentUrl","recordedBy") VALUES ('${key}','${g}','e2e fixture (not a human approval)',now(),'https://dev.invalid/e2e-fixture','E2E_FIXTURE') ON CONFLICT ("flagKey","gateId") DO NOTHING`);
  }
  start("kiorly", "npx", ["ts-node", "--transpile-only", path.join(here, "../feedback/fake-kiorly.ts"), String(PORTS.kiorly)], apiDir);
  start("passport", process.execPath, [path.join(here, "fake-passport.mjs"), String(PORTS.passport)], webDir);
  const out = path.join(state, "api-dist");
  console.log("[apply] compiling API…");
  execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out, "--incremental", "false"], { cwd: apiDir, stdio: "inherit" });
  writeFileSync(path.join(out, "package.json"), '{"type":"commonjs"}');
  start("api", process.execPath, [path.join(out, "main.js")], apiDir, { NODE_ENV: "development", PORT: String(PORTS.api), DATABASE_URL: URL_DB, PUBLIC_BASE_URL: `http://localhost:${PORTS.api}`, OIDC_ISSUER: `http://localhost:${PORTS.passport}`, OIDC_AUDIENCE: "kiorly-api", VERTICALS_MODE: "mock", KIORLY_BASE_URL: `http://127.0.0.1:${PORTS.kiorly}/marketplace/v1`, KIORLY_CLIENT_KEY: "kx_dev_client", KIORLY_WEBHOOK_SECRET: "kx_dev_webhook_secret", JOBS_ENABLED: "false", MESSAGING_MODE: "mock", PSP_MODE: "sandbox-fake", STORAGE_LOCAL_DIR: path.join(state, "vault") });
  start("web", "npx", ["vite", "--port", String(PORTS.web), "--strictPort"], webDir, { KIORLY_API_URL: `http://localhost:${PORTS.api}`, VITE_OIDC_AUTHORITY: `http://localhost:${PORTS.passport}` });
  await waitFor(`http://localhost:${PORTS.passport}/jwks`);
  await waitFor(`http://localhost:${PORTS.api}/api/v1/health/ready`);
  await waitFor(`http://localhost:${PORTS.web}/`);
  // the two SYNTHETIC listings (same ids as the fake Kiorly, which serves their free times): written straight into the throwaway database
  const raw = (id, en, ar, cl, dr, fee, gender) => JSON.stringify({ listingId: id, tenantId: "tn_e2e", clinicId: cl, clinicianId: dr, status: "LIVE", provider: { displayNameEn: en, displayNameAr: ar, specialty: "dermatology", languages: ["ar", "en"], gender, governorate: "Cairo", area: "Maadi", fees: [{ appointmentTypeId: "typ_1", nameEn: "Consultation", nameAr: "كشف", amount: fee, currency: "EGP" }], payers: [] }, clinic: { nameEn: "Nile Clinic", nameAr: "عيادة النيل", addressEn: "1 Street Maadi", addressAr: "شارع ١ المعادي", latitude: 29.96, longitude: 31.25, phone: "+20221234567", clinicalSpecialty: "dermatology", amenities: [], photos: [] } }).replace(/'/g, "''");
  for (const [id, en, ar, cl, dr, fee, gender] of [["lst_e2e_sara", "Dr Sara Hassan", "د. سارة حسن", "cl_1", "dr_1", 450, "FEMALE"], ["lst_e2e_omar", "Dr Omar Fathy", "د. عمر فتحي", "cl_2", "dr_2", 350, "MALE"]]) {
    await sql(DB, `INSERT INTO "Provider" (id, "tenantId", "clinicId", "clinicianId", status, "sourceVersion", market, "nameEn", "nameAr", "clinicNameEn", "clinicNameAr", specialty, "subSpecialties", languages, gender, governorate, area, "minFeeMinor", "maxFeeMinor", raw, "searchText", profession, edition, "careType", "serviceLocations") VALUES ('${id}', 'tn_e2e', '${cl}', '${dr}', 'LIVE', '${new Date().toISOString()}', 'EG', '${en}', '${ar}', 'Nile Clinic', 'عيادة النيل', 'dermatology', '{}', '{ar,en}', '${gender}', 'Cairo', 'Maadi', ${fee * 100}, ${fee * 100}, '${raw(id, en, ar, cl, dr, fee, gender)}'::jsonb, '${en.toLowerCase()} dermatology maadi', 'PHYSICIAN', 'CLINIC', 'DOCTORS', '{IN_CLINIC}') ON CONFLICT (id) DO NOTHING`);
  }
  console.log(`[apply] up: web :${PORTS.web}, API :${PORTS.api} (db ${DB}), fake Passport :${PORTS.passport}`);
} else if (cmd === "down") {
  stopAll(); console.log(`[apply] down (database ${DB} kept)`);
} else { console.error("usage: node e2e/apply/stack.mjs up|down"); process.exit(2); }
