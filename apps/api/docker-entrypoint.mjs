/**
 * Container PID 1 of the Kiorly API image: optional DB secret -> DATABASE_URL, optional `prisma migrate deploy` (PRISMA_MIGRATE_ON_BOOT=true),
 * (bounded retries, then exit 1: MIGRATE_MAX_ATTEMPTS default 8, MIGRATE_RETRY_BASE_MS default 5000), then the Nest server (which also mounts the public site when SITE_ROLE is all or site). Seeding never runs on boot (KX-21 section 09).
 * The Secrets Manager client is loaded only here, outside src/ (the no-@aws-sdk-outside-adapters rule covers the application code).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalClamd } from "./docker-clamd.mjs";
import { createSecretFetcher, dbSecretRef } from "./boot-db-secret.mjs";
import { resolveServiceEntry } from "./entrypoint-role.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const log = (m) => process.stderr.write(`[boot] ${m}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vpce = (h) => (h && typeof h === "string" ? `https://${h.trim().replace(/^Z[a-z0-9]+:(?=vpce-)/i, "")}` : undefined);

const intEnv = (k, d) => { const n = Number(process.env[k]); return Number.isInteger(n) && n > 0 ? n : d; };
/** Bounded: a boot that cannot get its database or its migrations EXITS NON-ZERO (the platform restarts it and the health check never goes green); it never serves on a half-migrated schema. */
const MAX_ATTEMPTS = intEnv("MIGRATE_MAX_ATTEMPTS", 8);
const RETRY_BASE_MS = intEnv("MIGRATE_RETRY_BASE_MS", 5000);
const fatal = (m) => { log(`FATAL: ${m}`); process.exit(1); };

async function loadDatabaseUrl(arn) {
  for (let attempt = 1; ; attempt++) {
    try {
      // Provider-neutral (W66): aws-sm (default) | huawei-csms | env — see boot-db-secret.mjs. The URL/SSL building stays here.
      const fetcher = createSecretFetcher(process.env);
      const j = JSON.parse((await fetcher(arn)) ?? "{}");
      const host = j.host ?? j.hostname ?? j.endpoint;
      if (!host) throw new Error("DB secret JSON has no host");
      // Match client-factory: sslmode=no-verify is refused in production-class; pilot/prod need a CA bundle.
      const secretEnv = (process.env.SECRET_ENVIRONMENT ?? "").trim();
      const prodClass = ["pilot", "prod"].includes(secretEnv) || (!secretEnv && process.env.NODE_ENV === "production");
      const ca = (process.env.DATABASE_SSL_CA || process.env.PGSSLROOTCERT || "").trim();
      let sslQuery = "sslmode=no-verify";
      if (prodClass) {
        if (!ca) throw new Error("production-class boot needs DATABASE_SSL_CA or PGSSLROOTCERT (sslmode=no-verify is refused)");
        sslQuery = `sslmode=verify-full&sslrootcert=${encodeURIComponent(ca)}`;
      } else if (ca) {
        sslQuery = `sslmode=verify-full&sslrootcert=${encodeURIComponent(ca)}`;
      }
      process.env.DATABASE_URL = `postgresql://${encodeURIComponent(String(j.username ?? ""))}:${encodeURIComponent(String(j.password ?? ""))}@${host}:${j.port ?? 5432}/${j.dbname ?? j.database ?? "postgres"}?schema=public&${sslQuery}`;
      log(`DATABASE_URL built for ${host}`); // host only, never the credentials
      return;
    } catch (e) {
      log(`DB secret fetch attempt ${attempt}/${MAX_ATTEMPTS} failed: ${e?.message ?? e}`);
      if (attempt >= MAX_ATTEMPTS) fatal(`the database secret could not be read after ${MAX_ATTEMPTS} attempts`);
      await sleep(Math.min(30_000, 750 * 2 ** Math.min(attempt - 1, 6)));
    }
  }
}

const run = (cmd, args) => new Promise((resolve) => {
  const c = spawn(cmd, args, { stdio: "inherit", env: process.env, cwd: here });
  c.on("error", () => resolve(127));
  c.on("close", (code) => resolve(code ?? 1));
});

// Resolved BEFORE any secret fetch or migration so a refused role costs nothing. KIORLY_SERVICE_ROLE selects the entry point (apps/api/entrypoint-role.mjs, fail closed): an unknown role exits 1 and never falls back to the monolith (G06 root cause). Unset still boots main.js (the marketplace service since #465); the boot-check CI job refuses an unset role.
const resolved = resolveServiceEntry(process.env);
if (!resolved.ok) fatal(resolved.message);
const MAIN = resolved.entry;
const bootSecretRef = dbSecretRef(process.env);
if (bootSecretRef && !process.env.DATABASE_URL) await loadDatabaseUrl(bootSecretRef);
if (process.env.PRISMA_MIGRATE_ON_BOOT === "true") {
  if (!process.env.DATABASE_URL) fatal("PRISMA_MIGRATE_ON_BOOT=true but neither DATABASE_URL nor DB_SECRET_ARN is set");
  for (let attempt = 1; ; attempt++) {
    log(`prisma migrate deploy (attempt ${attempt}/${MAX_ATTEMPTS})`);
    if ((await run("prisma", ["migrate", "deploy"])) === 0) { log("migrations applied"); break; }
    if (attempt >= MAX_ATTEMPTS) fatal(`prisma migrate deploy failed ${MAX_ATTEMPTS} times: not starting the server`);
    await sleep(Math.min(30_000, RETRY_BASE_MS * Math.min(attempt, 6)));
  }
}
// DAM scans fail closed until clamd answers. API boot does not wait on signature download.
void startLocalClamd();
const server = spawn(process.execPath, [path.join(here, "dist", MAIN)], { stdio: "inherit", env: process.env });
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.kill(sig));
server.on("exit", (code) => process.exit(code ?? 1));
