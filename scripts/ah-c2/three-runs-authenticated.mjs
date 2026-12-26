#!/usr/bin/env node
// AH-C2 Phase B, T-A8 strengthening (W718): the owned-tables-only scratch boot, run THREE times, with authenticated probes.
// One run proves nothing: earlier single runs of the same harness measured 3, 7, 8, 8, 8 missing relations. This driver reuses boot-on-owned-only-db.mjs by import
// (parser, manifest, guards, scratch database, log reader) and adds only: a manifest of probes, a synthetic token minted per run, a settle between runs, the UNION.
//
//   node scripts/ah-c2/three-runs-authenticated.mjs --out <report.json> [--runs 3] [--settle 45] [--in-run-settle-ms 20000] [--probe-drain-ms 150] [--tokens legacy|per-role] [--image postgres:18] [--manifest <file>]
//
// Safety: scratch PostgreSQL container on 127.0.0.1 only (removed after each run), a JWKS endpoint on 127.0.0.1 only, allow-list child environment,
// synthetic subjects only (TEST_ONLY style, `.invalid` addresses), tokens signed with a key pair generated in memory per run, never written to disk or printed
// (the report keeps a 12-hex SHA-256 digest of each token and of each key id, enough to prove runs did not reuse one). No TEST, LIVE or AWS host, no real credential.
// H2 (W764): the report also keeps which probe got which status and which relations the app log shows while that probe was in flight (probeTrace per run, probeTrace summary).
// Attribution is a WINDOW, not a proof: log lines that arrive in the probe's window (plus a short drain) are credited to it; background work in the same window can be mis-credited, so `unattributed` and `window` stay visible.
// H1 (W764): `--tokens per-role` replaces the single `kiorly_admin` staff token (a role no @Roles list names, so every /admin probe stopped at 403) by a least-privilege-first ladder of
// staff role sets, each with the fresh MFA step-up claims. A 403 is retried with the next rung; the first non-403 answer ends the probe (the probe reached its service). The claim shape mirrors the
// app's own test-token helper (apps/api/test/harness.ts `token()` and test/control-center-ao-helpers.ts `staff()`: kx_roles, acr/amr/auth_time step-up, cognito:groups, kx_role_assignments for super_admin).
// The default stays `legacy` so an H2-only run still reproduces the earlier union digest. Which rung reaches which route is MEASURED per run (probeTrace.role, attempts), never assumed.
// Labels: MEASURED-SCRATCH when every validity check holds, UNVERIFIED otherwise. The result is a FLOOR (routes probed, settle window); it never states that a criterion is MET.
// Exit codes: 0 measurement valid (says nothing about the criterion), 1 measurement invalid (report written, UNVERIFIED), 2 refused or bad usage, 3 prerequisites missing.
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { API_ROOT, REPO_ROOT, assertLocalDatabaseUrl, defaultDeps, groupRelations, ownerManifest, parseMissingObjects, readPostgresLog, stripAnsi } from './boot-on-owned-only-db.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST = join(HERE, 'three-runs-manifest.json');
export const BEARER_CLASSES = ['patient', 'ops_admin'];
const ROLES = { patient: ['patient'], ops_admin: ['kiorly_admin'] };
/** Per-role staff ladder (H1), least privilege first. Role sets follow Docs/INTERNAL_ROLES.md: finance and support are held next to `ops_admin`; `super_admin` carries `ops_admin` as the app's own helper does. */
export const OPS_ROLE_LADDER = [
  { role: 'ops_admin', roles: ['ops_admin'] },
  { role: 'finance', roles: ['ops_admin', 'finance'] },
  { role: 'support', roles: ['ops_admin', 'support'] },
  { role: 'marketplace_super_admin', roles: ['marketplace_super_admin'] },
  { role: 'super_admin', roles: ['super_admin', 'ops_admin'], assignments: true },
];
export const TOKEN_PROFILES = ['legacy', 'per-role'];
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const digest12 = (s) => sha256(String(s)).slice(0, 12);
const b64u = (b) => Buffer.from(b).toString('base64url');

// ------------------------------------------------------------------ manifest
/** Problems of a manifest against the probe set it names. Empty list = usable. */
export function validateManifest(manifest, probeSet) {
  const errors = [];
  if (manifest?.schema !== 'ah-c2-three-runs-manifest/1') errors.push('manifest schema is not ah-c2-three-runs-manifest/1');
  const ids = Array.isArray(manifest?.probeIds) ? manifest.probeIds : [];
  if (new Set(ids).size !== ids.length) errors.push('probeIds has duplicates');
  if (manifest?.probeIdsSha256 !== sha256(ids.join('\n'))) errors.push('probeIdsSha256 does not match probeIds (list changed without its digest)');
  const byId = new Map((probeSet?.probes ?? []).map((p) => [p.id, p]));
  const unknown = ids.filter((i) => !byId.has(i));
  if (unknown.length) errors.push(`${unknown.length} probe id(s) not in the probe set`);
  const bearer = ids.filter((i) => BEARER_CLASSES.includes(byId.get(i)?.auth)).length;
  const min = Number(manifest?.minBearerProbes);
  if (!(min >= 40)) errors.push(`minBearerProbes ${manifest?.minBearerProbes} is below the required 40`);
  if (bearer < Math.max(40, min || 0)) errors.push(`only ${bearer} bearer-authenticated probes (patient, ops_admin), at least 40 required`);
  if (!(manifest?.runs >= 3)) errors.push(`runs ${manifest?.runs} is below 3`);
  if (!(manifest?.settleBetweenRunsSeconds >= 45)) errors.push(`settleBetweenRunsSeconds ${manifest?.settleBetweenRunsSeconds} is below 45`);
  const unauth = ids.filter((i) => byId.get(i)?.auth === 'none').length;
  if (unauth < 19) errors.push(`only ${unauth} unauthenticated probes, the 19 of the T-A8 baseline must stay`);
  return errors;
}

/** The ordered probes of a manifest, joined with method, path and auth class from the probe set. */
export function resolveProbes(manifest, probeSet) {
  const byId = new Map(probeSet.probes.map((p) => [p.id, p]));
  return manifest.probeIds.map((id) => { const p = byId.get(id); return { id, method: p.method, path: p.path, auth: p.auth }; });
}

// ------------------------------------------------------------------ synthetic tokens (in memory only)
/** One ES256 key pair and one JWKS per run. The private key never leaves this object. */
export function newRunKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = `scratch-${randomBytes(6).toString('hex')}`;
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };
  return { kid, jwks: { keys: [jwk] }, privateKey };
}

/** Compact ES256 JWT for a synthetic subject. `issuer` must be the local JWKS origin. */
export function mintSyntheticToken(keys, { issuer, cls, runIndex, roles, stepUp = false, assignments = false, nowSec = Math.floor(Date.now() / 1000) }) {
  const sub = `synthetic-${cls}-run${runIndex}-${randomBytes(4).toString('hex')}`;
  const header = { alg: 'ES256', typ: 'JWT', kid: keys.kid };
  const payload = { iss: issuer, aud: 'kiorly-api', sub, iat: nowSec, nbf: nowSec - 5, exp: nowSec + 600, jti: randomBytes(12).toString('hex'), azp: 'ah-c2-synthetic-harness', email: `${sub}@example.invalid`, email_verified: true, name: 'Synthetic TEST_ONLY', kx_roles: roles ?? ROLES[cls] ?? [] };
  if (stepUp) Object.assign(payload, { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: nowSec }); // fresh MFA, same shape as the app's test helper
  if (roles) payload['cognito:groups'] = roles;
  if (assignments) payload.kx_role_assignments = [{ role: 'super_admin', productScope: '*', countries: ['*'], verticals: ['*'] }];
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const signature = createSign('SHA256').update(input).sign({ key: keys.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${b64u(signature)}`;
}

/** Local JWKS endpoint (`/jwks`) on 127.0.0.1, ephemeral port. */
export function startJwksServer(jwks) {
  return new Promise((res, rej) => {
    const srv = createServer((req, rsp) => { if (req.url === '/jwks') { rsp.setHeader('content-type', 'application/json'); rsp.end(JSON.stringify(jwks)); } else { rsp.statusCode = 404; rsp.end('{}'); } });
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => res({ port: srv.address().port, origin: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(() => r())) }));
  });
}

/** Refuse any issuer that is not a plain 127.0.0.1 origin. */
export function assertLocalIssuer(raw) {
  let u; try { u = new URL(String(raw)); } catch { throw new Error('refused: issuer is not a parseable URL'); }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1') throw new Error(`refused: issuer host "${u.hostname}" is not 127.0.0.1`);
  return u;
}

// ------------------------------------------------------------------ the measurement
/**
 * Union and per-run counts of missing relations, plus the validity checks that decide MEASURED-SCRATCH or UNVERIFIED.
 * `runs[i]`: { index, booted, relations: string[], columns: number, postgresLogRead, probeDigest, bearerProbes, tokenDigests: string[], keyDigest, probes: n }
 */
export function summarise(runs, manifest) {
  const sets = runs.map((r) => new Set(r.relations));
  const union = [...new Set(runs.flatMap((r) => r.relations))].sort();
  const inAll = union.filter((n) => sets.length > 0 && sets.every((s) => s.has(n)));
  const checks = {
    runCount: { value: runs.length, threshold: manifest.runs, ok: runs.length === manifest.runs },
    runIndexesDistinct: { value: new Set(runs.map((r) => r.index)).size, threshold: manifest.runs, ok: new Set(runs.map((r) => r.index)).size === manifest.runs },
    allBooted: { value: runs.filter((r) => r.booted).length, threshold: manifest.runs, ok: runs.length > 0 && runs.every((r) => r.booted) },
    postgresLogReadEveryRun: { value: runs.filter((r) => r.postgresLogRead).length, threshold: manifest.runs, ok: runs.length > 0 && runs.every((r) => r.postgresLogRead) },
    sameProbeListEveryRun: { value: new Set(runs.map((r) => r.probeDigest)).size, threshold: 1, ok: runs.length > 0 && new Set(runs.map((r) => r.probeDigest)).size === 1 },
    bearerProbesEveryRun: { value: Math.min(...runs.map((r) => r.bearerProbes), Infinity), threshold: manifest.minBearerProbes, ok: runs.length > 0 && runs.every((r) => r.bearerProbes >= manifest.minBearerProbes) },
    tokensNotReused: { value: new Set(runs.flatMap((r) => r.tokenDigests)).size, threshold: runs.reduce((n, r) => n + r.tokenDigests.length, 0), ok: runs.length > 0 && new Set(runs.flatMap((r) => r.tokenDigests)).size === runs.reduce((n, r) => n + r.tokenDigests.length, 0) },
    keysNotReused: { value: new Set(runs.map((r) => r.keyDigest)).size, threshold: runs.length, ok: runs.length > 0 && new Set(runs.map((r) => r.keyDigest)).size === runs.length },
  };
  const valid = Object.values(checks).every((c) => c.ok);
  return {
    label: valid ? 'MEASURED-SCRATCH' : 'UNVERIFIED',
    valid, checks,
    perRunMissingRelationCounts: runs.map((r) => r.relations.length),
    union: { count: union.length, relations: union, digest: digest12(union.join(',')) },
    presentInEveryRun: inAll.length,
    presentInSomeRunsOnly: union.filter((n) => !inAll.includes(n)),
    scope: 'FLOOR, not a total',
    criterionClaim: 'NONE',
    note: 'the union over the runs is still a floor: only the manifest probes and the settle windows were exercised; a criterion is never marked MET here',
  };
}

// ------------------------------------------------------------------ one run
const HEADERS_JSON = { accept: 'application/json', 'content-type': 'application/json' };

/** Status buckets of the probes of one run. `authAccepted` = bearer probes that got past the authentication guard (any status but 401). */
export function bucketProbes(results) {
  const bearer = results.filter((r) => BEARER_CLASSES.includes(r.auth));
  const n = (f) => results.filter(f).length;
  return {
    total: results.length, bearer: bearer.length,
    authAccepted: bearer.filter((r) => typeof r.status === 'number' && r.status !== 401).length,
    status2xx: n((r) => r.status >= 200 && r.status < 300), status401: n((r) => r.status === 401), status403: n((r) => r.status === 403),
    status404: n((r) => r.status === 404), status4xxOther: n((r) => r.status >= 400 && r.status < 500 && ![401, 403, 404].includes(r.status)),
    status5xx: n((r) => r.status >= 500), noAnswer: n((r) => typeof r.status !== 'number'),
    reachedService: bearer.filter((r) => typeof r.status === 'number' && r.status !== 401 && r.status !== 403).length, // bearer probes that got past the authentication AND the role/workspace guards
  };
}

/** Relations named as missing in a slice of the app log (same parser and grouping as the whole-run union). Sorted, unique, names only. */
export function relationsInWindow(text, owner) {
  const findings = parseMissingObjects(stripAnsi(text), 'app-log');
  return [...new Set(groupRelations(findings, owner.nonOwned, owner.owned).map((g) => g.relation))].sort();
}

/**
 * Probe-to-status and probe-to-relations over all runs (counts, ids and relation names only; no token, no body).
 * `probes` order is the manifest order, so the output is deterministic. `unattributed` = relations in the union that no probe window showed
 * (start-up or background work); `relationToProbes` is the inverse map.
 */
export function summariseProbeTrace(runs, unionRelations = []) {
  const traced = runs.filter((r) => Array.isArray(r.probeTrace));
  const order = []; const by = new Map();
  for (const r of traced) for (const t of r.probeTrace) {
    if (!by.has(t.id)) { by.set(t.id, { id: t.id, auth: t.auth, statuses: [], rels: new Set() }); order.push(t.id); }
    const e = by.get(t.id); e.statuses.push(t.status); for (const x of t.relations ?? []) e.rels.add(x);
  }
  const probes = order.map((id) => { const e = by.get(id); return { id, auth: e.auth, statuses: e.statuses, statusStable: new Set(e.statuses.map(String)).size === 1, relations: [...e.rels].sort() }; });
  const relationToProbes = {};
  for (const p of probes) for (const x of p.relations) (relationToProbes[x] ??= []).push(p.id);
  for (const k of Object.keys(relationToProbes)) relationToProbes[k].sort();
  const attributed = new Set(Object.keys(relationToProbes));
  return { attribution: 'window', runsTraced: traced.length, probes, relationToProbes: Object.fromEntries(Object.keys(relationToProbes).sort().map((k) => [k, relationToProbes[k]])), unattributed: unionRelations.filter((x) => !attributed.has(x)).sort(), probesWithRelations: probes.filter((p) => p.relations.length).length };
}

async function runOnce({ index, opts, probes, probeDigest, ddl, manifest, env, deps, logLines }) {
  const run = { index, booted: false, relations: [], columns: 0, postgresLogRead: false, probeDigest, bearerProbes: probes.filter((p) => BEARER_CLASSES.includes(p.auth)).length, tokenDigests: [], keyDigest: '', probes: probes.length };
  let db; let child; let jwks; const logs = { app: '', pg: '' };
  const cleanup = async () => { try { child?.kill('SIGKILL'); } catch { /* gone */ } if (db) { try { deps.sh('docker', ['rm', '-f', db.name]); } catch { /* gone */ } } if (jwks) await jwks.close().catch(() => {}); };
  const onSignal = () => { cleanup().finally(() => process.exit(130)); };
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, onSignal);
  try {
    const keys = newRunKeys();
    run.keyDigest = digest12(keys.kid + JSON.stringify(keys.jwks));
    jwks = await deps.startJwks(keys.jwks);
    assertLocalIssuer(jwks.origin);
    db = await deps.startScratchDatabase({ image: opts.image, hostPort: await deps.freePort() });
    assertLocalDatabaseUrl(db.url);
    deps.sh('docker', ['exec', '-i', db.name, 'psql', '-U', 'postgres', '-d', 'owned', '-v', 'ON_ERROR_STOP=1', '-q'], { input: ddl, stdio: ['pipe', 'pipe', 'pipe'] });
    const appPort = await deps.freePort();
    const childEnv = { PATH: env.PATH, HOME: env.HOME, NODE_ENV: 'development', DATABASE_URL: db.url, PORT: String(appPort), KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:9', SEPARATION_PORT_SECRET: randomBytes(24).toString('hex'), OIDC_ISSUER: jwks.origin, OIDC_AUDIENCE: 'kiorly-api' };
    child = deps.spawn('node', ['dist/main-marketplace.js'], { cwd: API_ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { logs.app += d; }); child.stderr.on('data', (d) => { logs.app += d; });
    const t0 = Date.now();
    let up = false;
    while (Date.now() - t0 < 120000 && child.exitCode === null && !up) {
      try { up = (await deps.fetch(`http://127.0.0.1:${appPort}/api/v1/health/live`, { signal: AbortSignal.timeout(2000) })).status === 200; } catch { /* not yet */ }
      if (!up) await deps.sleep(500);
    }
    run.booted = up;
    const perRole = opts.tokens === 'per-role';
    const tokens = Object.fromEntries(BEARER_CLASSES.map((cls) => [cls, mintSyntheticToken(keys, { issuer: jwks.origin, cls, runIndex: index })]));
    const ladder = perRole ? OPS_ROLE_LADDER.map((r) => ({ role: r.role, token: mintSyntheticToken(keys, { issuer: jwks.origin, cls: r.role, runIndex: index, roles: r.roles, stepUp: true, assignments: !!r.assignments }) })) : [];
    run.tokenProfile = perRole ? 'per-role' : 'legacy';
    run.tokenDigests = perRole ? [digest12(tokens.patient), ...ladder.map((r) => digest12(r.token))] : BEARER_CLASSES.map((cls) => digest12(tokens[cls]));
    const results = []; const probeTrace = [];
    if (up) {
      for (const p of probes) {
        const logMark = logs.app.length;
        // legacy: one attempt with the class token. per-role: ops_admin probes walk the ladder until a non-403 answer; everything else is one attempt.
        const rungs = perRole && p.auth === 'ops_admin' ? ladder : [{ role: p.auth, token: tokens[p.auth] }];
        const attempts = []; let status = null; let body = ''; let role = rungs[0].role;
        for (const rung of rungs) {
          const headers = { ...HEADERS_JSON };
          if (rung.token) headers.authorization = `Bearer ${rung.token}`;
          if (p.auth === 'product_hmac') headers['x-kiorly-product-key'] = `scratch-${randomBytes(4).toString('hex')}`; // unregistered key: the guard answers 401 after its own lookup
          status = null; body = ''; role = rung.role;
          try { const r = await deps.fetch(`http://127.0.0.1:${appPort}${p.path}`, { method: p.method, headers, ...(p.method === 'POST' ? { body: '{}' } : {}), signal: AbortSignal.timeout(15000) }); status = r.status; body = (await r.text()).slice(0, 2000); } catch (e) { status = `ERR ${e.name}`; }
          attempts.push(status);
          if (status !== 403) break;
        }
        results.push({ id: p.id, auth: p.auth, status });
        if (opts.probeDrainMs > 0) await deps.sleep(opts.probeDrainMs); // let the child's piped log lines of this probe arrive before the window closes
        probeTrace.push({ id: p.id, auth: p.auth, status, ...(perRole && p.auth === 'ops_admin' ? { role, attempts } : {}), relations: relationsInWindow(logs.app.slice(logMark), manifest) });
        logs.app += `\n[http ${p.path}] ${body}\n`;
      }
      await deps.sleep(Math.max(0, opts.inRunSettleMs - (Date.now() - t0)));
    }
    run.probeBuckets = bucketProbes(results);
    run.probeTrace = probeTrace;
    const pgRead = readPostgresLog(() => deps.readPgLog(db.name));
    logs.pg = pgRead.text; run.postgresLogRead = pgRead.read;
    const findings = [...parseMissingObjects(stripAnsi(logs.app), 'app-log'), ...parseMissingObjects(logs.pg, 'postgres-log')];
    const grouped = groupRelations(findings, manifest.nonOwned, manifest.owned);
    run.relations = grouped.map((g) => g.relation);
    run.relationDetail = grouped.map((g) => ({ relation: g.relation, classification: g.classification, occurrences: g.occurrences, modules: g.modules }));
    run.columns = new Set(findings.filter((f) => f.kind === 'column').map((f) => `${f.relation ?? ''}.${f.name}`)).size;
    logLines(`run ${index}: booted=${run.booted} probes=${results.length} bearer=${run.probeBuckets.bearer} authAccepted=${run.probeBuckets.authAccepted} reachedService=${run.probeBuckets.reachedService} 5xx=${run.probeBuckets.status5xx} missingRelations=${run.relations.length} postgresLogRead=${run.postgresLogRead} tokenDigests=${run.tokenDigests.join('/')}`);
  } catch (e) {
    run.error = String(e.message ?? e).slice(0, 300);
    logLines(`run ${index}: ERROR ${run.error}`);
  } finally {
    for (const sig of ['SIGINT', 'SIGTERM']) process.removeListener(sig, onSignal);
    await cleanup();
  }
  return run;
}

// ------------------------------------------------------------------ main
export function parseArgs(argv) {
  const o = { out: undefined, runs: undefined, settle: undefined, inRunSettleMs: undefined, probeDrainMs: 150, tokens: 'legacy', image: 'postgres:18', manifest: DEFAULT_MANIFEST };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = argv[++i]; else if (a === '--runs') o.runs = Number(argv[++i]); else if (a === '--settle') o.settle = Number(argv[++i]);
    else if (a === '--in-run-settle-ms') o.inRunSettleMs = Number(argv[++i]); else if (a === '--probe-drain-ms') o.probeDrainMs = Number(argv[++i]); else if (a === '--tokens') { o.tokens = argv[++i]; if (!TOKEN_PROFILES.includes(o.tokens)) throw new Error(`--tokens must be one of ${TOKEN_PROFILES.join(', ')}`); } else if (a === '--image') o.image = argv[++i]; else if (a === '--manifest') o.manifest = resolve(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

export const defaultThreeRunDeps = () => ({ ...defaultDeps(), startJwks: startJwksServer, readFile: (f) => readFileSync(f, 'utf8') });

export async function main(argv = process.argv.slice(2), env = process.env, depsOverride = {}) {
  const deps = { ...defaultThreeRunDeps(), ...depsOverride };
  const log = (m) => deps.log(m);
  const opts = parseArgs(argv);
  for (const k of Object.keys(env)) if (/^DATABASE_URL/.test(k) && env[k]) assertLocalDatabaseUrl(env[k]);
  const manifestFile = JSON.parse(deps.readFile(opts.manifest));
  const probeSet = JSON.parse(deps.readFile(join(dirname(opts.manifest), manifestFile.probeSetFile ?? 'probe-set.json')));
  const manifest = { ...manifestFile, ...(opts.runs !== undefined ? { runs: opts.runs } : {}), ...(opts.settle !== undefined ? { settleBetweenRunsSeconds: opts.settle } : {}) };
  const errors = validateManifest(manifest, probeSet);
  if (errors.length) { log(`refused: ${errors.join('; ')}`); return 2; }
  opts.inRunSettleMs = opts.inRunSettleMs ?? manifest.inRunSettleSeconds * 1000;
  const probes = resolveProbes(manifest, probeSet);
  const probeDigest = digest12(probes.map((p) => `${p.method} ${p.path} ${p.auth}`).join('\n'));
  const outFile = resolve(opts.out ?? join(REPO_ROOT, 'ah-c2-three-runs-report.json'));
  const owner = ownerManifest(JSON.parse(deps.readFile(join(API_ROOT, 'boundaries', 'table-database-map.json'))));
  const report = { schema: 'ah-c2-three-runs-authenticated/1', generatedBy: 'scripts/ah-c2/three-runs-authenticated.mjs', repoHead: (() => { try { return deps.sh('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']).trim(); } catch { return 'unknown'; } })(), safety: 'scratch PostgreSQL on 127.0.0.1, JWKS on 127.0.0.1, synthetic subjects, in-memory tokens, no TEST/LIVE/AWS, no secret', manifestDigest: digest12(JSON.stringify(manifest)), probeListDigest: probeDigest, ownedTables: owner.owned.length, nonOwnedTables: Object.keys(owner.nonOwned).length, runsRequested: manifest.runs, settleBetweenRunsSeconds: manifest.settleBetweenRunsSeconds, inRunSettleMs: opts.inRunSettleMs, tokenProfile: opts.tokens, runs: [], labels: ['UNVERIFIED'] };
  const write = () => { mkdirSync(dirname(outFile), { recursive: true }); writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`); };

  const missing = [];
  if (!deps.exists(join(API_ROOT, 'dist', 'main-marketplace.js'))) missing.push('apps/api/dist/main-marketplace.js');
  try { deps.sh('docker', ['info', '--format', '{{.ServerVersion}}']); } catch { missing.push('a running docker daemon'); }
  if (missing.length) { report.prerequisitesMissing = missing; write(); log(`prerequisites missing: ${missing.join('; ')} (UNVERIFIED)`); return 3; }

  let ddl;
  try {
    deps.sh('node', ['scripts/data-split.mjs', 'schemas'], { cwd: API_ROOT });
    ddl = deps.sh('npx', ['--no-install', 'prisma7', 'migrate', 'diff', '--from-empty', '--to-schema', 'prisma/split/marketplace/schema.prisma', '--script'], { cwd: API_ROOT, env: { PATH: env.PATH, HOME: env.HOME, DATABASE_URL: 'postgresql://postgres:x@127.0.0.1:1/owned?schema=public' }, maxBuffer: 64 * 1024 * 1024 });
  } catch (e) { report.error = `schema generation failed: ${String(e.message ?? e).slice(0, 200)}`; write(); log(report.error); return 3; }

  for (let i = 1; i <= manifest.runs; i++) {
    if (i > 1) { log(`settle ${manifest.settleBetweenRunsSeconds} s before run ${i}`); await deps.sleep(manifest.settleBetweenRunsSeconds * 1000); }
    report.runs.push(await runOnce({ index: i, opts, probes, probeDigest, ddl, manifest: owner, env, deps, logLines: log }));
  }
  const summary = summarise(report.runs, manifest);
  summary.probeTrace = summariseProbeTrace(report.runs, summary.union.relations);
  report.summary = summary; report.labels = [summary.label];
  write();
  log(`report: ${outFile}`);
  log(`label=${summary.label} runs=${report.runs.length}/${manifest.runs} perRunMissingRelations=${summary.perRunMissingRelationCounts.join(',')} unionMissingRelations=${summary.union.count} unionDigest=${summary.union.digest} probesWithRelations=${summary.probeTrace.probesWithRelations} unattributedRelations=${summary.probeTrace.unattributed.length} inEveryRun=${summary.presentInEveryRun} (a FLOOR; no criterion is claimed)`);
  if (!summary.valid) log(`UNVERIFIED: failed checks: ${Object.entries(summary.checks).filter(([, c]) => !c.ok).map(([k]) => k).join(', ')}`);
  return summary.valid ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(String(e.message ?? e)); process.exitCode = 2; });
}
