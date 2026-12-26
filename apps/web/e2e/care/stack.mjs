// Private stack for the "My care" browser journeys (wave 2, wc-patient): a THROWAWAY database on a private Postgres, the fake Passport (fake-passport.mjs),
// the Kiorly API from this checkout with the mock vertical products (VERTICALS_MODE=mock) and the web dev server. Launch-locked Kiorly gates are recorded as
// clearly labelled E2E-FIXTURE rows in that database only (like apps/api/test/harness.ts). Never the shared dev database or ports 3000, 5173, 5175, 5433.
//   CARE_PG=postgresql://postgres:postgres@127.0.0.1:55731 node e2e/care/stack.mjs up | down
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
const DB = "kx_care_e2e";
const URL_DB = `${PG}/${DB}?schema=public`;
export const PORTS = { passport: 4741, api: 4742, web: 5193 };
const waitFor = async (url, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${url}`); };
const sql = async (db, q) => { const c = new pg.Client({ connectionString: `${PG}/${db}` }); await c.connect(); try { return await c.query(q); } finally { await c.end(); } };
mkdirSync(state, { recursive: true });
const stopAll = () => { for (const n of ["passport", "api", "web"]) { const f = path.join(state, `${n}.pid`); if (existsSync(f)) { try { process.kill(-Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { /* gone */ } } } };
const start = (name, cmd, args, cwd, env = {}) => { const p = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, ...env } }); p.unref(); writeFileSync(path.join(state, `${name}.pid`), String(p.pid)); };

const cmd = process.argv[2];
if (cmd === "up") {
  stopAll(); await new Promise((r) => setTimeout(r, 1500));
  if (!(await sql("postgres", `SELECT 1 FROM pg_database WHERE datname='${DB}'`)).rowCount) await sql("postgres", `CREATE DATABASE ${DB}`);
  execFileSync("npx", ["prisma7", "migrate", "deploy"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  execFileSync("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: URL_DB }, stdio: "inherit" });
  for (const [key, ids] of [["dental.marketplace", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["dental.patient_app", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["kiorly.radiology_bookings", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["clinic.home_visits", ["GHV1", "GHV2"]], ["kiorly.resolution_center", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["kiorly.patient_care_hub", ["E2E-FIXTURE-NOT-A-REAL-GATE"]], ["kiorly.home_visits", ["GHV1", "GHV2"]]]) {
    for (const g of ids) await sql(DB, `INSERT INTO "FlagGateEvidence" ("flagKey","gateId","approver","approvedOn","documentUrl","recordedBy") VALUES ('${key}','${g}','e2e fixture (not a human approval)',now(),'https://dev.invalid/e2e-fixture','E2E_FIXTURE') ON CONFLICT ("flagKey","gateId") DO NOTHING`);
  }
  start("passport", process.execPath, [path.join(here, "fake-passport.mjs"), String(PORTS.passport)], webDir);
  const out = path.join(state, "api-dist");
  console.log("[care] compiling API…");
  execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out, "--incremental", "false"], { cwd: apiDir, stdio: "inherit" });
  writeFileSync(path.join(out, "package.json"), '{"type":"commonjs"}');
  start("api", process.execPath, [path.join(out, "main.js")], apiDir, { NODE_ENV: "development", PORT: String(PORTS.api), DATABASE_URL: URL_DB, PUBLIC_BASE_URL: `http://localhost:${PORTS.api}`, OIDC_ISSUER: `http://localhost:${PORTS.passport}`, OIDC_AUDIENCE: "kiorly-api", VERTICALS_MODE: "mock", JOBS_ENABLED: "false", MESSAGING_MODE: "mock", PSP_MODE: "sandbox-fake", STORAGE_LOCAL_DIR: path.join(state, "vault") });
  start("web", "npx", ["vite", "--port", String(PORTS.web), "--strictPort"], webDir, { KIORLY_API_URL: `http://localhost:${PORTS.api}`, VITE_OIDC_AUTHORITY: `http://localhost:${PORTS.passport}` });
  await waitFor(`http://localhost:${PORTS.passport}/jwks`);
  await waitFor(`http://localhost:${PORTS.api}/api/v1/health/ready`);
  await waitFor(`http://localhost:${PORTS.web}/`);
  console.log(`[care] up: web :${PORTS.web}, API :${PORTS.api} (db ${DB}), fake Passport :${PORTS.passport}`);
} else if (cmd === "down") {
  stopAll(); console.log(`[care] down (database ${DB} kept)`);
} else { console.error("usage: node e2e/care/stack.mjs up|down"); process.exit(2); }
