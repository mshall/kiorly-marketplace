// Private diagnostics stack for the patient Playwright flows (playwright.dx.config.ts). Everything is its own: databases dx_kiorex and dx_account, Passport :4930, Kiorly API :4933,
// patient web :5930, fake Clinic and fake Lab on ephemeral loopback ports. Nothing on the shared stack (:3010 :4000 :4400 :5180 :5181) is read, written or stopped.
// The launch-locked diagnostics flags are NOT enabled here: the spec records TEST-FIXTURE gate rows itself (after the flag-OFF tests), like apps/api/test/harness.ts. Synthetic data only.
//   node e2e/dx/stack.mjs up | down
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, "../../../api");
const accountDir = path.resolve(here, "../../../../../kiorex-account");
const idpDir = path.join(accountDir, "apps/dev-idp");
const state = path.join(here, ".state");
const NODE_BIN = process.env.NODE26_BIN ?? `${process.env.HOME}/.local/node-26/node-v26.13.1-darwin-arm64/bin`;
const PATH = `${NODE_BIN}:/Users/postgres/bin:${process.env.PATH}`;
const PSQL = process.env.PSQL ?? "/Users/postgres/bin/psql";
const PG_DUMP = process.env.PG_DUMP ?? "/Users/postgres/bin/pg_dump";
const P = { passport: 4930, upstream: 4931, api: 4933, web: 5930 };
const DB = "dx_kiorex", ADB = "dx_account";
const url = (d) => `postgresql://postgres:postgres@127.0.0.1:5433/${d}?schema=public&connection_limit=6`;
const env0 = { ...process.env, PATH, PGPASSWORD: "postgres" };
const psql = (db, sql) => execFileSync(PSQL, ["-h", "127.0.0.1", "-p", "5433", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-tAc", sql], { env: env0, encoding: "utf8" });
const run = (cmd, args, env = {}, cwd = apiDir) => execFileSync(cmd, args, { cwd, env: { ...env0, ...env }, stdio: "inherit" });
const waitFor = async (u, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(u)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${u}`); };
const pidFile = (n) => path.join(state, `${n}.pid`);
const stopAll = () => { for (const n of ["web", "api", "fakes", "passport"]) { const f = pidFile(n); if (existsSync(f)) { const p = Number(readFileSync(f, "utf8")); try { process.kill(-p, "SIGTERM"); } catch { try { process.kill(p, "SIGTERM"); } catch { /* gone */ } } rmSync(f, { force: true }); } } };
const start = (name, cwd, cmd, args, env = {}) => {
  const log = path.join(state, `${name}.log`); writeFileSync(log, "");
  const p = spawn("bash", ["-c", `exec "$0" "$@" >> "${log}" 2>&1`, cmd, ...args], { cwd, detached: true, stdio: "ignore", env: { ...env0, ...env } });
  p.unref(); writeFileSync(pidFile(name), String(p.pid));
};

const apiEnv = (ports) => {
  const dev = Object.fromEntries(readFileSync(path.join(apiDir, ".env.example"), "utf8").split("\n").filter((l) => /^[A-Z_0-9]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return {
    ...dev, NODE_ENV: "development", PORT: String(P.api), DATABASE_URL: url(DB), PUBLIC_BASE_URL: `http://localhost:${P.api}`, KIORLY_PAY_LINK_BASE_URL: `http://localhost:${P.api}/api/v1/pay/links`,
    OIDC_ISSUER: `http://localhost:${P.passport}`, KIORLY_BASE_URL: `http://127.0.0.1:${ports.kiorly}/marketplace/v1`, KIORLY_LAB_BASE_URL: `http://127.0.0.1:${ports.lab}`,
    JOBS_ENABLED: "true", OUTBOX_POLL_INTERVAL_MS: "700", PSP_MODE: "sandbox-fake", MESSAGING_MODE: "log", VIDEO_MODE: "mock", AI_PROVIDER: "fake", SANDBOX_PAYMENTS_ALLOWED: "true",
    LAB_TAKE_RATE_BPS: "400", FEE_STATEMENT_VAT_BPS: "1400", QUIET_HOURS_START: "0", QUIET_HOURS_END: "0", STORAGE_LOCAL_DIR: path.join(state, "vault"),
    LAB_INTAKE_PARTNERS: "ext_doc_1:0123456789abcdef0123456789abcdef", // external ordering doctor (synthetic key)
  };
};
const syncProviders = () => run(process.execPath, [path.join(here, "sync-providers.cjs"), path.join(here, ".api-dist")], { ...apiEnv(JSON.parse(readFileSync(path.join(state, "ports.json"), "utf8"))), JOBS_ENABLED: "false", NODE_PATH: path.join(apiDir, "node_modules") + ":" + path.resolve(apiDir, "../../node_modules") });

mkdirSync(state, { recursive: true });
const cmd = process.argv[2];
if (cmd === "up") {
  stopAll(); await new Promise((r) => setTimeout(r, 1500));
  for (const d of [DB, ADB]) { psql("postgres", `DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); psql("postgres", `CREATE DATABASE ${d}`); }
  // Passport database: a clone of the dev one (it carries the seeded synthetic test patient +201000000001), nothing written back
  execFileSync("bash", ["-c", `"${PG_DUMP}" -h 127.0.0.1 -p 5433 -U postgres kiorex_account | "${PSQL}" -q -h 127.0.0.1 -p 5433 -U postgres -d ${ADB} >/dev/null 2>&1`], { env: env0 });
  run("npx", ["prisma7", "migrate", "deploy"], { DATABASE_URL: url(DB) });
  run("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { DATABASE_URL: url(DB) });
  // Kiorly's market gate (Egypt live) as the API harness does it; the diagnostics flags are left locked for the flag-OFF tests
  psql(DB, `INSERT INTO "FlagGateEvidence" ("flagKey","gateId","approver","approvedOn","documentUrl","recordedBy") VALUES ('market.eg.live','E2E-FIXTURE-NOT-A-REAL-GATE','e2e fixture (not a human approval)',now(),'https://dev.invalid/e2e-fixture','E2E_FIXTURE') ON CONFLICT ("flagKey","gateId") DO NOTHING`);
  // Passport with this stack's ports only
  const idp = readFileSync(path.join(accountDir, "config/idp.json"), "utf8").replaceAll("localhost:5180", `localhost:${P.web}`).replaceAll("localhost:4000", `localhost:${P.api}`).replaceAll("localhost:4400", `localhost:${P.passport}`).replaceAll("localhost:4401", `localhost:${P.upstream}`);
  writeFileSync(path.join(state, "idp.json"), idp);
  start("passport", idpDir, "npx", ["tsx", "src/index.ts"], { NODE_ENV: "development", PORT: String(P.passport), KX_FAKE_UPSTREAM_PORT: String(P.upstream), KX_IDP_CONFIG: path.join(state, "idp.json"), DATABASE_URL: url(ADB) });
  // fake Clinic + fake Lab
  rmSync(path.join(state, "ports.json"), { force: true });
  start("fakes", apiDir, "npx", ["ts-node", "--transpile-only", path.join(apiDir, "test/dx-fakes.ts"), path.join(state, "ports.json")]);
  for (let i = 0; i < 90 && !existsSync(path.join(state, "ports.json")); i++) await new Promise((r) => setTimeout(r, 1000));
  const ports = JSON.parse(readFileSync(path.join(state, "ports.json"), "utf8"));
  psql(DB, `UPDATE "PartnerRegistration" SET "baseUrl" = 'http://127.0.0.1:${ports.lab}' WHERE kind = 'LAB'`);
  console.log("[dx] compiling API…");
  run("npx", ["prisma7", "generate"]); // the shared node_modules client may have been generated by another checkout
  const out = path.join(here, ".api-dist");
  run("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out, "--incremental", "false"]);
  writeFileSync(path.join(out, "package.json"), '{"type":"commonjs"}');
  start("api", apiDir, process.execPath, [path.join(out, "main.js")], apiEnv(ports));
  await waitFor(`http://localhost:${P.api}/api/v1/health/ready`);
  await waitFor(`http://localhost:${P.passport}/.well-known/openid-configuration`);
  syncProviders(); // the fake Clinic's provider reaches the catalogue (the periodic job would do it within 5 minutes)
  writeFileSync(path.join(state, "up"), new Date().toISOString());
  console.log(`[dx] up: passport :${P.passport}, API :${P.api} (db ${DB}), fakes ${JSON.stringify(ports)}; web :${P.web} is started by playwright`);
} else if (cmd === "sync") {
  syncProviders();
} else if (cmd === "down") {
  stopAll();
  try { psql("postgres", `DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); psql("postgres", `DROP DATABASE IF EXISTS ${ADB} WITH (FORCE)`); } catch { /* best effort */ }
  rmSync(path.join(here, ".api-dist"), { recursive: true, force: true });
  console.log("[dx] down (databases dropped)");
} else { console.error("usage: node e2e/dx/stack.mjs up|down"); process.exit(2); }
