// Private stack for the patient-web UI/UX review (screenshots, axe, Lighthouse) — 3 Dec 2026.
//
// REAL: the Kiorly API (built from this checkout) on its own database, the API's HMAC-verifying fake Clinic (e2e/home/fake-kiorly-server.cts),
// the web dev server. REPLACED: Passport — a tiny local issuer serves an RS256 JWKS at <issuer>/jwks (the only thing the API reads) and the
// browser gets a signed-in session injected (e2e/ui-review/session.ts). Passport's own hosted pages are reviewed in kiorex-account.
// Never the shared databases or ports: the Postgres URL is REQUIRED (UI_PG, e.g. postgresql://postgres:postgres@127.0.0.1:55731), and the
// ports default to 4977 (API), 4978 (issuer), 5977 (web).
//
//   UI_PG=postgresql://postgres:postgres@127.0.0.1:55731 node e2e/ui-review/private-stack.mjs up | down
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, "../../../api");
const state = path.join(here, ".state");
const PG = process.env.UI_PG;
const DB = process.env.UI_DB ?? "kx_ui_review";
const API_PORT = Number(process.env.UI_API_PORT ?? 4977), ISS_PORT = Number(process.env.UI_ISSUER_PORT ?? 4978), WEB_PORT = Number(process.env.UI_WEB_PORT ?? 5977);
const OWNER_PORT = Number(process.env.UI_OWNER_PORT ?? 4975); // the stack's flag owner (flag-owner.cts): signed snapshot source and gate recording since W0
const API_INTERNAL_PORT = Number(process.env.UI_API_INTERNAL_PORT ?? 4976); // real-provider mode only: the marketplace API listens here, the gateway answers on API_PORT
const ISSUER = `http://localhost:${ISS_PORT}`;
const cmd = process.argv[2];
mkdirSync(state, { recursive: true });

const stopAll = () => {
  for (const n of ["gateway", "api", "owner", "fake", "provider", "issuer"]) {
    const f = path.join(state, `${n}.pid`);
    if (existsSync(f)) { try { process.kill(-Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { try { process.kill(Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { /* gone */ } } rmSync(f, { force: true }); }
  }
};
const start = (name, file, args, env = {}, cwd = apiDir) => {
  const p = spawn(process.execPath, [...(/\.c?ts$/.test(file) ? ["-r", "ts-node/register/transpile-only"] : []), file, ...args], { cwd, detached: true, stdio: ["ignore", openSync(path.join(state, `${name}.log`), "w"), openSync(path.join(state, `${name}.err`), "w")], env: { ...process.env, ...env } });
  p.unref(); writeFileSync(path.join(state, `${name}.pid`), String(p.pid));
};
const waitFor = async (url, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${url}`); };
const run = (c, args, env = {}, cwd = apiDir) => execFileSync(c, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" });

if (cmd === "gateway") {
  // child mode (real provider only): the single origin the web app and the seeds talk to; see gateway.mjs
  await import("./gateway.mjs");
} else if (cmd === "issuer") {
  // child mode: serve the discovery document and the public JWKS of the key in .state/issuer-key.json
  const { publicJwk } = JSON.parse(readFileSync(path.join(state, "issuer-key.json"), "utf8"));
  createServer((req, res) => {
    res.setHeader("content-type", "application/json"); res.setHeader("access-control-allow-origin", "*");
    if (req.url === "/jwks") return void res.end(JSON.stringify({ keys: [publicJwk] }));
    if (req.url === "/.well-known/openid-configuration") return void res.end(JSON.stringify({ issuer: ISSUER, jwks_uri: `${ISSUER}/jwks`, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, end_session_endpoint: `${ISSUER}/session/end`, userinfo_endpoint: `${ISSUER}/me` }));
    res.statusCode = 404; res.end("{}");
  }).listen(ISS_PORT, "127.0.0.1");
} else if (cmd === "up") {
  if (!PG || /:5433\b/.test(PG)) { console.error("UI_PG is required and must not be the shared :5433 server"); process.exit(2); }
  stopAll(); await new Promise((r) => setTimeout(r, 1500));
  const admin = `${PG}/postgres`, url = `${PG}/${DB}?schema=public`;
  const { Client } = await import("pg");
  const c = new Client({ connectionString: admin }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`); await c.query(`CREATE DATABASE "${DB}"`); await c.end();
  run("npx", ["prisma7", "migrate", "deploy"], { DATABASE_URL: url });
  run("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { DATABASE_URL: url, NODE_ENV: "development" });
  const { generateKeyPair, exportJWK } = await import("jose");
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid: "ui-review", alg: "RS256", use: "sig" };
  writeFileSync(path.join(state, "issuer-key.json"), JSON.stringify({ privateJwk: { ...(await exportJWK(privateKey)), kid: "ui-review", alg: "RS256" }, publicJwk, issuer: ISSUER, api: `http://localhost:${API_PORT}`, gateApi: process.env.UI_REAL_PROVIDER_DIR ? undefined : `http://127.0.0.1:${OWNER_PORT}`, web: `http://localhost:${WEB_PORT}` }));
  start("issuer", fileURLToPath(import.meta.url), ["issuer"]);
  console.log("[ui] compiling API…");
  const out = path.join(here, ".api-dist");
  run("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out, "--incremental", "false"]);
  writeFileSync(path.join(out, "package.json"), '{"type":"commonjs"}');
  const portFile = path.join(state, "fake.port"); rmSync(portFile, { force: true });
  start("fake", path.resolve(here, "../home/fake-kiorly-server.cts"), [portFile]);
  for (let i = 0; i < 60 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 500));
  const fakePort = readFileSync(portFile, "utf8").trim();
  // The marketplace boots only with its provider peer (service separation). Two ways to provide it, both on throwaway local state:
  //  - default: the in-repo fake provider (apps/api/test/fake-provider-server.ts, test only) on the same database; it answers signed ports for the registry fixtures only.
  //  - UI_REAL_PROVIDER_DIR=<built kiorly-provider-services checkout> (W202, #514): the REAL provider service, as the `two-service` CI job runs it: its own database, signed ports,
  //    the stack's local issuer for its bearer-token checks, the fake Clinic as its catalogue/slot source. Booking (search, slots, hold, confirm) is the provider's, never a fake's.
  const PROVIDER_PORT = Number(process.env.UI_PROVIDER_PORT ?? 4979), PORT_SECRET = "ui-review-fake-pair-secret-0123456789abcdef"; // test-only value shared by the local processes; no real secret
  const realProvider = process.env.UI_REAL_PROVIDER_DIR ? path.resolve(process.env.UI_REAL_PROVIDER_DIR) : "";
  const provLog = path.join(state, "provider.log");
  let peerEnv = {};
  if (realProvider) {
    const provUrl = `${PG}/${DB}_provider?schema=public`;
    const c2 = new Client({ connectionString: admin }); await c2.connect();
    await c2.query(`DROP DATABASE IF EXISTS "${DB}_provider" WITH (FORCE)`); await c2.query(`CREATE DATABASE "${DB}_provider"`); await c2.end();
    const provApi = path.join(realProvider, "apps/api");
    run("npx", ["--no-install", "prisma7", "migrate", "deploy"], { DATABASE_URL: provUrl }, provApi);
    const env = { SEPARATION_PORT_SECRET: PORT_SECRET, SEPARATION_PORT_CALLER: "provider", KIORLY_SERVICE_ROLE: "provider", SEPARATION_PORT_ALLOWED_CALLERS: "marketplace", SEPARATION_PEER_MARKETPLACE_URL: `http://127.0.0.1:${API_INTERNAL_PORT}`,
      DATABASE_URL: provUrl, PORT: String(PROVIDER_PORT), JOBS_ENABLED: "true", OUTBOX_POLL_INTERVAL_MS: "250", PSP_MODE: "sandbox-fake", OIDC_ISSUER: ISSUER, OIDC_AUDIENCE: "kiorly-api",
      KIORLY_BASE_URL: `http://127.0.0.1:${fakePort}/marketplace/v1`, INTEGRATION_MODES_EXEMPT: "true", MARKET_PROFILE_REFRESH_MS: "1000", SEPARATION_PORT_BREAKER_THRESHOLD: "100000", SEPARATION_PORT_BREAKER_RESET_MS: "250" /* the provider starts before the marketplace listens: a call made in between must not leave a circuit open (same values as the two-service job) */, KX_PAY_ORCHESTRATION: "true", KX_PAY_MARKETPLACE_ORCHESTRATED: "true", DEPOSIT_DEFAULT_MINOR: "5000" };
    // the ports the provider answers and the marketplace-owned ones it calls back (same lists as the two-service job)
    for (const p of ["PAY", "PROVIDER_DIRECTORY", "BOOKING", "OWNER_BOOKING_EVENT_READS", "OWNER_BOOKING_INTENT_READS", "OWNER_BOOKING_INTENT_TX", "OWNER_PROVIDER_DIRECTORY_READS", "OWNER_PROVIDER_INDEX_WRITES", "SERVICE_HANDLE_PROVIDER", "OWNER_READ_PROVIDER", "OWNER_WRITE_PROVIDER"]) env[`SEPARATION_PORT_${p}_SERVE`] = "true";
    for (const p of ["OWNER_READ_MARKETPLACE", "OWNER_WRITE_MARKETPLACE", "SERVICE_HANDLE_MARKETPLACE"]) env[`SEPARATION_PORT_${p}_REMOTE`] = "true";
    start("provider", path.join(realProvider, "apps/api/dist/main.js"), [], env, realProvider);
    await waitFor(`http://127.0.0.1:${PROVIDER_PORT}/api/v1/health/live`, 90_000);
    peerEnv = { KIORLY_SERVICE_ROLE: "marketplace", SEPARATION_PEER_SHARED_URL: `http://127.0.0.1:${PROVIDER_PORT}`, SEPARATION_PORT_OWNER_READ_MARKETPLACE_SERVE: "true", SEPARATION_PORT_OWNER_WRITE_MARKETPLACE_SERVE: "true", SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_SERVE: "true" };
  } else {
    start("provider", path.resolve(here, "provider-peer.cts"), [], { DATABASE_URL: url, SEPARATION_PORT_SECRET: PORT_SECRET, FAKE_PROVIDER_PORT: String(PROVIDER_PORT) });
    for (let i = 0; i < 90 && !(existsSync(provLog) && readFileSync(provLog, "utf8").includes("fake provider listening")); i++) await new Promise((r) => setTimeout(r, 1000));
  }
  // W0: the marketplace service reads flags from the signed snapshot, so the stack needs its owner (flag-owner.cts) on the same throwaway database BEFORE the API starts.
  start("owner", path.resolve(here, "flag-owner.cts"), [], { DATABASE_URL: url, NODE_ENV: "development", OWNER_PORT: String(OWNER_PORT) });
  await waitFor(`http://127.0.0.1:${OWNER_PORT}/health`, 90_000);
  start("api", path.join(out, "main.js"), [], {
    KIORLY_CONTROL_PLANE_URL: `http://127.0.0.1:${OWNER_PORT}`, KIORLY_FLAGS_SECRET: "ff_dev_secret_change_me" /* the dev seed's PUBLIC test secret for product kiorly (prisma/seed.ts); never a real value */, KIORLY_FLAGS_POLL_MS: "1000", KIORLY_FLAGS_CACHE_FILE: path.join(state, "flag-snapshot.json"),
    SEPARATION_PEER_PROVIDER_URL: `http://127.0.0.1:${PROVIDER_PORT}`, SEPARATION_PORT_SECRET: PORT_SECRET, SEPARATION_PORT_CALLER: "marketplace", ...peerEnv,
    NODE_ENV: "development", PORT: String(realProvider ? API_INTERNAL_PORT : API_PORT), DATABASE_URL: url, OIDC_ISSUER: ISSUER, OIDC_AUDIENCE: "kiorly-api",
    PUBLIC_BASE_URL: `http://localhost:${API_PORT}`, PUBLIC_APP_URL: `http://localhost:${WEB_PORT}`, KIORLY_BASE_URL: `http://127.0.0.1:${fakePort}/marketplace/v1`,
    SITE_SSR_BUNDLE: path.resolve(here, "../../dist-public/server/entry-server.cjs"), SITE_PUBLIC_CLIENT_DIR: path.resolve(here, "../../dist-public/client"), // the public SSR pages (Lighthouse); build them first: npm run build:public
    STORAGE_LOCAL_DIR: path.join(state, "vault"), JOBS_ENABLED: "false", MESSAGING_MODE: "mock", VIDEO_MODE: "mock", PSP_MODE: "sandbox-fake", SAFETY_DELIVERY_MODE: "mock",
  });
  if (realProvider) {
    await waitFor(`http://127.0.0.1:${API_INTERNAL_PORT}/api/v1/health/ready`);
    start("gateway", fileURLToPath(import.meta.url), ["gateway"], { GATEWAY_PORT: String(API_PORT), GATEWAY_MARKETPLACE_URL: `http://127.0.0.1:${API_INTERNAL_PORT}`, GATEWAY_PROVIDER_URL: `http://127.0.0.1:${PROVIDER_PORT}`, GATEWAY_OWNER_URL: `http://127.0.0.1:${OWNER_PORT}` });
  }
  await waitFor(`http://localhost:${API_PORT}/api/v1/health/ready`);
  console.log(`[ui] up: API :${API_PORT} (db ${DB}), issuer :${ISS_PORT}, fake Clinic :${fakePort}. Web: KIORLY_API_URL=http://localhost:${API_PORT} VITE_OIDC_AUTHORITY=${ISSUER} npx vite --port ${WEB_PORT} --strictPort`);
} else if (cmd === "down") {
  stopAll(); console.log("[ui] down");
} else { console.error("usage: UI_PG=… node e2e/ui-review/private-stack.mjs up|down"); process.exit(2); }
