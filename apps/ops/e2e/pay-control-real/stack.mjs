// Kiorly Pay WS6 Payment Control Center on a PRIVATE real stack (4 Dec 2026).
//
// REAL: the Kiorly API built from this checkout, listening on its own port with its own Postgres database (migrated), Kiorly Pay orchestration on in
// SIMULATED mode (synthetic provider only, PSP_MODE sandbox-fake, messaging mock, jobs off). REPLACED: Passport. A tiny local issuer serves an RS256 JWKS
// (the only thing the API reads to verify a token); the browser gets a signed-in session injected (session.ts). The ops console runs in Vite with /api
// proxied to the private API. Never the shared databases or ports: PCC_PG is REQUIRED and may not be :5433; ports default to 4961 (API) and 4962 (issuer).
//
//   PCC_PG=postgresql://postgres:postgres@127.0.0.1:56941 node e2e/pay-control-real/stack.mjs up | down
//   then: npx ts-node (see seed.ts) and npx playwright test -c playwright.paycontrol-real.config.ts
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, "../../../api");
export const STATE = path.resolve(here, "../../test-results/pay-control-real/.state");
const PG = process.env.PCC_PG;
const DB = process.env.PCC_DB ?? "kx_pcc_real";
const API_PORT = Number(process.env.PCC_API_PORT ?? 4961), ISS_PORT = Number(process.env.PCC_ISSUER_PORT ?? 4962);
const ISSUER = `http://localhost:${ISS_PORT}`;
const cmd = process.argv[2];
mkdirSync(STATE, { recursive: true });

const stopAll = () => {
  for (const n of ["api", "issuer"]) {
    const f = path.join(STATE, `${n}.pid`);
    if (existsSync(f)) { try { process.kill(-Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { try { process.kill(Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { /* gone */ } } rmSync(f, { force: true }); }
  }
};
const start = (name, file, args, env = {}) => {
  const p = spawn(process.execPath, [file, ...args], { cwd: apiDir, detached: true, stdio: ["ignore", openSync(path.join(STATE, `${name}.log`), "w"), openSync(path.join(STATE, `${name}.err`), "w")], env: { ...process.env, ...env } });
  p.unref(); writeFileSync(path.join(STATE, `${name}.pid`), String(p.pid));
};
const waitFor = async (url, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${url}`); };
const run = (c, args, env = {}) => execFileSync(c, args, { cwd: apiDir, env: { ...process.env, ...env }, stdio: "inherit" });

if (cmd === "issuer") {
  const { publicJwk } = JSON.parse(readFileSync(path.join(STATE, "issuer-key.json"), "utf8"));
  createServer((req, res) => {
    res.setHeader("content-type", "application/json"); res.setHeader("access-control-allow-origin", "*");
    if (req.url === "/jwks") return void res.end(JSON.stringify({ keys: [publicJwk] }));
    if (req.url === "/.well-known/openid-configuration") return void res.end(JSON.stringify({ issuer: ISSUER, jwks_uri: `${ISSUER}/jwks`, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, end_session_endpoint: `${ISSUER}/session/end`, userinfo_endpoint: `${ISSUER}/me` }));
    res.statusCode = 404; res.end("{}");
  }).listen(ISS_PORT, "127.0.0.1");
} else if (cmd === "up") {
  if (!PG || /:5433\b/.test(PG)) { console.error("PCC_PG is required and must not be the shared :5433 server"); process.exit(2); }
  stopAll(); await new Promise((r) => setTimeout(r, 1000));
  const url = `${PG}/${DB}?schema=public`;
  const { Client } = await import("pg");
  const c = new Client({ connectionString: `${PG}/postgres` }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`); await c.query(`CREATE DATABASE "${DB}"`); await c.end();
  run("npx", ["prisma7", "migrate", "deploy"], { DATABASE_URL: url });
  run("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { DATABASE_URL: url, NODE_ENV: "development" }); // flag registry and the dev product keys (ff_<product>_dev)
  const { generateKeyPair, exportJWK } = await import("jose");
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid: "pcc-real", alg: "RS256", use: "sig" };
  writeFileSync(path.join(STATE, "issuer-key.json"), JSON.stringify({ privateJwk: { ...(await exportJWK(privateKey)), kid: "pcc-real", alg: "RS256" }, publicJwk, issuer: ISSUER, api: `http://localhost:${API_PORT}`, db: url }));
  start("issuer", fileURLToPath(import.meta.url), ["issuer"]);
  if (!process.env.PCC_SKIP_BUILD) {
    console.log("[pcc] compiling API…");
    run("npx", ["prisma7", "generate"]);
    // The vendored @kiorex packages this checkout pins (apps/api/package.json, file:../../vendor/*.tgz) can be newer than a shared node_modules. They are
    // unpacked into a private overlay next to the compiled API (Node resolves it first), so the shared install is never touched.
    const deps = JSON.parse(readFileSync(path.join(apiDir, "package.json"), "utf8")).dependencies;
    for (const [name, spec] of Object.entries(deps)) {
      if (!name.startsWith("@kiorex/") || !String(spec).startsWith("file:")) continue;
      const dest = path.join(STATE, "node_modules", name); rmSync(dest, { recursive: true, force: true }); mkdirSync(dest, { recursive: true });
      execFileSync("tar", ["-xzf", path.resolve(apiDir, String(spec).slice(5)), "-C", dest, "--strip-components=1"]);
    }
    // Type errors that come only from the shared install's older typings do not block the emit; the build must still produce main.js.
    try { run("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", path.join(STATE, "api-dist"), "--incremental", "false"]); } catch { console.warn("[pcc] tsc reported type errors (shared node_modules typings); using the emitted JavaScript"); }
    if (!existsSync(path.join(STATE, "api-dist", "main.js"))) { console.error("[pcc] API build produced no main.js"); process.exit(1); }
    writeFileSync(path.join(STATE, "api-dist", "package.json"), '{"type":"commonjs"}');
  }
  start("api", path.join(STATE, "api-dist", "main.js"), [], {
    NODE_ENV: "development", PORT: String(API_PORT), DATABASE_URL: url, OIDC_ISSUER: ISSUER, OIDC_AUDIENCE: "kiorly-api",
    PUBLIC_BASE_URL: `http://localhost:${API_PORT}`, KIORLY_BASE_URL: "http://127.0.0.1:9/marketplace/v1", STORAGE_LOCAL_DIR: path.join(STATE, "vault"),
    JOBS_ENABLED: "false", MESSAGING_MODE: "mock", VIDEO_MODE: "mock", PSP_MODE: "sandbox-fake", SAFETY_DELIVERY_MODE: "mock",
    KX_PAY_ORCHESTRATION: "true", GROWTH_CONFIG_DAILY_VERSION_BUDGET: "200",
    KX_PCC_SYNTH_KEY: "synthetic-value-never-shown", // a SET credential the console must show as SET, never as a value
  });
  await waitFor(`http://localhost:${API_PORT}/api/v1/health/ready`);
  console.log(`[pcc] up: API :${API_PORT} (db ${DB}), issuer :${ISS_PORT}`);
} else if (cmd === "down") {
  stopAll(); console.log("[pcc] down");
} else { console.error("usage: PCC_PG=… node e2e/pay-control-real/stack.mjs up|down"); process.exit(2); }
