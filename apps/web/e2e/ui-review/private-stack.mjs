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
const ISSUER = `http://localhost:${ISS_PORT}`;
const cmd = process.argv[2];
mkdirSync(state, { recursive: true });

const stopAll = () => {
  for (const n of ["api", "fake", "provider", "issuer"]) {
    const f = path.join(state, `${n}.pid`);
    if (existsSync(f)) { try { process.kill(-Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { try { process.kill(Number(readFileSync(f, "utf8")), "SIGTERM"); } catch { /* gone */ } } rmSync(f, { force: true }); }
  }
};
const start = (name, file, args, env = {}) => {
  const p = spawn(process.execPath, [...(/\.c?ts$/.test(file) ? ["-r", "ts-node/register/transpile-only"] : []), file, ...args], { cwd: apiDir, detached: true, stdio: ["ignore", openSync(path.join(state, `${name}.log`), "w"), openSync(path.join(state, `${name}.err`), "w")], env: { ...process.env, ...env } });
  p.unref(); writeFileSync(path.join(state, `${name}.pid`), String(p.pid));
};
const waitFor = async (url, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 700)); } throw new Error(`timeout waiting for ${url}`); };
const run = (c, args, env = {}) => execFileSync(c, args, { cwd: apiDir, env: { ...process.env, ...env }, stdio: "inherit" });

if (cmd === "issuer") {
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
  run("npx", ["prisma", "migrate", "deploy"], { DATABASE_URL: url });
  run("npx", ["ts-node", "--transpile-only", "prisma/seed.ts"], { DATABASE_URL: url, NODE_ENV: "development" });
  const { generateKeyPair, exportJWK } = await import("jose");
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid: "ui-review", alg: "RS256", use: "sig" };
  writeFileSync(path.join(state, "issuer-key.json"), JSON.stringify({ privateJwk: { ...(await exportJWK(privateKey)), kid: "ui-review", alg: "RS256" }, publicJwk, issuer: ISSUER, api: `http://localhost:${API_PORT}`, web: `http://localhost:${WEB_PORT}` }));
  start("issuer", fileURLToPath(import.meta.url), ["issuer"]);
  console.log("[ui] compiling API…");
  const out = path.join(here, ".api-dist");
  run("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out, "--incremental", "false"]);
  writeFileSync(path.join(out, "package.json"), '{"type":"commonjs"}');
  const portFile = path.join(state, "fake.port"); rmSync(portFile, { force: true });
  start("fake", path.resolve(here, "../home/fake-kiorly-server.cts"), [portFile]);
  for (let i = 0; i < 60 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 500));
  const fakePort = readFileSync(portFile, "utf8").trim();
  // The marketplace boots only with its provider peer (service separation): the in-repo fake provider answers the signed ports (apps/api/test/fake-provider-server.ts, test only) on the same database.
  const PROVIDER_PORT = Number(process.env.UI_PROVIDER_PORT ?? 4979), PORT_SECRET = "ui-review-fake-pair-secret-0123456789abcdef"; // test-only value shared by the two local processes; no real secret
  const provLog = path.join(state, "provider.log");
  start("provider", path.resolve(apiDir, "test/fake-provider-server.ts"), [], { DATABASE_URL: url, SEPARATION_PORT_SECRET: PORT_SECRET, FAKE_PROVIDER_PORT: String(PROVIDER_PORT) });
  for (let i = 0; i < 90 && !(existsSync(provLog) && readFileSync(provLog, "utf8").includes("fake provider listening")); i++) await new Promise((r) => setTimeout(r, 1000));
  start("api", path.join(out, "main.js"), [], {
    SEPARATION_PEER_PROVIDER_URL: `http://127.0.0.1:${PROVIDER_PORT}`, SEPARATION_PORT_SECRET: PORT_SECRET, SEPARATION_PORT_CALLER: "marketplace",
    NODE_ENV: "development", PORT: String(API_PORT), DATABASE_URL: url, OIDC_ISSUER: ISSUER, OIDC_AUDIENCE: "kiorly-api",
    PUBLIC_BASE_URL: `http://localhost:${API_PORT}`, PUBLIC_APP_URL: `http://localhost:${WEB_PORT}`, KIORLY_BASE_URL: `http://127.0.0.1:${fakePort}/marketplace/v1`,
    SITE_SSR_BUNDLE: path.resolve(here, "../../dist-public/server/entry-server.cjs"), SITE_PUBLIC_CLIENT_DIR: path.resolve(here, "../../dist-public/client"), // the public SSR pages (Lighthouse); build them first: npm run build:public
    STORAGE_LOCAL_DIR: path.join(state, "vault"), JOBS_ENABLED: "false", MESSAGING_MODE: "mock", VIDEO_MODE: "mock", PSP_MODE: "sandbox-fake", SAFETY_DELIVERY_MODE: "mock",
  });
  await waitFor(`http://localhost:${API_PORT}/api/v1/health/ready`);
  console.log(`[ui] up: API :${API_PORT} (db ${DB}), issuer :${ISS_PORT}, fake Clinic :${fakePort}. Web: KIORLY_API_URL=http://localhost:${API_PORT} VITE_OIDC_AUTHORITY=${ISSUER} npx vite --port ${WEB_PORT} --strictPort`);
} else if (cmd === "down") {
  stopAll(); console.log("[ui] down");
} else { console.error("usage: UI_PG=… node e2e/ui-review/private-stack.mjs up|down"); process.exit(2); }
