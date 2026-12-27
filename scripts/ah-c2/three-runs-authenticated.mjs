#!/usr/bin/env node
// AH-C2 Phase B, T-A8 strengthening (W718): the owned-tables-only scratch boot, run THREE times, with authenticated probes.
// One run proves nothing: earlier single runs of the same harness measured 3, 7, 8, 8, 8 missing relations. This driver reuses boot-on-owned-only-db.mjs by import
// (parser, manifest, guards, scratch database, log reader) and adds only: a manifest of probes, a synthetic token minted per run, a settle between runs, the UNION.
//
//   node scripts/ah-c2/three-runs-authenticated.mjs --out <report.json> [--runs 3] [--settle 45] [--in-run-settle-ms 20000] [--probe-drain-ms 150] [--tokens legacy|per-role|per-role-reach] [--image postgres:18] [--manifest <file>] [--jit-grant-remote]
//   --jit-grant-remote (V22.5 CP-15 P3, OPT-IN, default OFF): adds the two fixed non-secret P3 cut-over child-env settings SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE=true and
//   SEPARATION_PEER_SHARED_URL=http://127.0.0.1:9 (unreachable scratch owner: the guard reads JIT grants through the signed port and fails closed to zero JIT). Without the flag
//   the child env and the report are byte-for-byte the baseline measurement (no JIT port env, no report field).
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
// P12-32 (design `_docs/separation/AH_C2_P12_32_HARNESS_PROFILES_DESIGN_2026-12-27.md`): `--tokens per-role-reach` is an opt-in profile that adds three structured-seat rungs (market-assigned `ops_admin@EG`,
// Business department `kiorly_sales@business`, scoped CMS `marketing@cms`), tried FIRST for the four ops probes that stayed 403 on every H1 rung, with the unchanged H1 ladder as fallback. It also sets six fixed
// non-secret scratch child-env switches (four default-OFF gates, `CONTROL_CENTER_MARKETS=EG`, `JOBS_ENABLED=false`) and one request override (`?markets=EG` for `admin-passport-scale-supply`). Nothing is read
// from the caller's environment or CLI: the profile is a constant table, so no arbitrary env/secret/value can be injected. Under this profile only, the report carries `profile`, `profileDigest`, `reach`, per-trace
// `rungIds` and (for a final 403) `denialCode` (only the stable error code, never a body/message/token). Legacy and per-role keep their old child env, tokens, rung lists, requests, token digests, trace shape and union digests.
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
export const TOKEN_PROFILES = ['legacy', 'per-role', 'per-role-reach'];
/** P12-32 opt-in scratch profile: never the default. Its constants are fixed below; no CLI/env input reaches the child through this profile. */
export const REACH_PROFILE = 'per-role-reach';
/** The only pilot/deployment market; used by the seat rows, CONTROL_CENTER_MARKETS and the supply query override so they cannot drift. */
export const REACH_MARKET = 'EG';
/** Fixed non-secret child-env switches added only under `per-role-reach` (four default-OFF gates, market pin, CMS job timer off). */
export const REACH_ENV = {
  PASSPORT_V2_HUB_ENABLED: 'true',
  PASSPORT_SUPPLY_INTELLIGENCE_ENABLED: 'true',
  CONTROL_CENTER_ACTIVITY_POLICY_ENABLED: 'true',
  CONTROL_CENTER_CMS_PUBLISH_ENABLED: 'true',
  CONTROL_CENTER_MARKETS: REACH_MARKET,
  JOBS_ENABLED: 'false',
};
/** Three structured-seat rungs minted only under `per-role-reach`: one role family per token, fresh MFA step-up, explicit EG country, exact seat rows. */
export const REACH_RUNGS = [
  { id: 'ops_admin@EG', roles: ['ops_admin'], roleAssignments: [{ role: 'ops_admin', productScope: 'marketplace', countries: [REACH_MARKET], verticals: ['*'] }] },
  { id: 'kiorly_sales@business', roles: ['kiorly_sales'], roleAssignments: [{ role: 'kiorly_sales', productScope: 'business', countries: [REACH_MARKET], verticals: ['*'] }] },
  { id: 'marketing@cms', roles: ['marketing'], roleAssignments: [{ role: 'marketing', productScope: 'marketplace', countries: [REACH_MARKET], verticals: ['*'] }] },
];
/** The one request override: the supply report needs a non-empty `markets` query inside the caller's seat (403 MARKET_REQUIRED otherwise). */
export const REACH_REQUEST_OVERRIDES = { 'admin-passport-scale-supply': (p) => `${p.path}?markets=${REACH_MARKET}` };
/** Probe id -> the new rung tried first under `per-role-reach`; the unchanged OPS_ROLE_LADDER follows as fallback. Other ops probes walk the ladder only. */
export const REACH_RUNG_ORDER = {
  'admin-passport-v2-hub-contracts': 'ops_admin@EG',
  'admin-passport-scale-supply': 'ops_admin@EG',
  'admin-growth-activity-policies': 'kiorly_sales@business',
  'admin-cms-dam-catalogue': 'marketing@cms',
};
/** Machine-readable 403 codes -> the gate the code names. An unknown code still names a service denial gate; no code is UNEXPLAINED. */
export const DENIAL_GATE_NAMES = {
  FEATURE_DISABLED: 'feature switch / env gate',
  FORBIDDEN_ROLE: 'role allow-list gate',
  FORBIDDEN_SCOPE: 'ABAC scope gate',
  FORBIDDEN_WORKSPACE: 'workspace gate',
  FORBIDDEN_MIXED_ROLES: 'mixed role-family gate',
  FORBIDDEN_COUNTRY: 'country seat gate',
  FORBIDDEN_STEP_UP: 'fresh MFA step-up gate',
  MARKET_REQUIRED: 'authorized-markets query gate (markets missing or empty)',
  MARKET_NOT_AUTHORIZED: 'authorized-markets gate (requested market not in the seat)',
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const digest12 = (s) => sha256(String(s)).slice(0, 12);
const b64u = (b) => Buffer.from(b).toString('base64url');

/** Deterministic canonical JSON (sorted keys, no whitespace) for the profile digest only; contains no token or key. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

/** Effective request path for a probe under a token profile: the one supply override applies only under `per-role-reach`. */
export function effectiveProbePath(probe, tokens) {
  if (tokens !== REACH_PROFILE) return probe.path;
  const override = REACH_REQUEST_OVERRIDES[probe.id];
  return override ? override(probe) : probe.path;
}

/** Rung ids the `per-role-reach` plan tries for each probe, in manifest order. Non-ops probes are one class-token attempt. */
export function reachRungPlan(probes) {
  const ladderIds = OPS_ROLE_LADDER.map((r) => r.role);
  const plan = {};
  for (const p of probes) {
    if (p.auth !== 'ops_admin') plan[p.id] = [p.auth];
    else if (REACH_RUNG_ORDER[p.id]) plan[p.id] = [REACH_RUNG_ORDER[p.id], ...ladderIds];
    else plan[p.id] = [...ladderIds];
  }
  return plan;
}

/** The fixed `per-role-reach` profile definition recorded in the report: deterministic, no token, key or secret in it. */
export function reachProfile(probes) {
  const definition = {
    id: REACH_PROFILE,
    env: { ...REACH_ENV },
    requestOverrides: Object.fromEntries(Object.entries(REACH_REQUEST_OVERRIDES).map(([id, fn]) => [id, fn({ path: '' })])),
    rungPlan: reachRungPlan(probes),
    rungs: REACH_RUNGS.map((r) => ({ id: r.id, roles: [...r.roles], roleAssignments: r.roleAssignments.map((row) => ({ ...row, countries: [...row.countries], verticals: [...row.verticals] })) })),
  };
  return { ...definition, digest: digest12(canonicalJson(definition)) };
}

/** Only the stable error `code` of a 403 JSON body (never a message or the body itself); anything else is UNEXPLAINED. */
export function denialCodeOf(status, body) {
  if (status !== 403) return undefined;
  try {
    const parsed = JSON.parse(body);
    const code = parsed && typeof parsed.code === 'string' ? parsed.code : '';
    return /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'UNEXPLAINED';
  } catch { return 'UNEXPLAINED'; }
}

/** One-line explanation that names the gate a denial code stands for. */
export function explainDenial(denialCode) {
  if (!denialCode || denialCode === 'UNEXPLAINED') return 'UNEXPLAINED: 403 with no machine-readable denial code (gate not identified)';
  return `${denialCode}: ${DENIAL_GATE_NAMES[denialCode] ?? 'service denial gate'}`;
}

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
export function mintSyntheticToken(keys, { issuer, cls, runIndex, roles, stepUp = false, assignments = false, roleAssignments = null, nowSec = Math.floor(Date.now() / 1000) }) {
  const sub = `synthetic-${cls}-run${runIndex}-${randomBytes(4).toString('hex')}`;
  const header = { alg: 'ES256', typ: 'JWT', kid: keys.kid };
  const payload = { iss: issuer, aud: 'kiorly-api', sub, iat: nowSec, nbf: nowSec - 5, exp: nowSec + 600, jti: randomBytes(12).toString('hex'), azp: 'ah-c2-synthetic-harness', email: `${sub}@example.invalid`, email_verified: true, name: 'Synthetic TEST_ONLY', kx_roles: roles ?? ROLES[cls] ?? [] };
  if (stepUp) Object.assign(payload, { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: nowSec }); // fresh MFA, same shape as the app's test helper
  if (roles) payload['cognito:groups'] = roles;
  if (assignments) payload.kx_role_assignments = [{ role: 'super_admin', productScope: '*', countries: ['*'], verticals: ['*'] }];
  if (Array.isArray(roleAssignments)) payload.kx_role_assignments = roleAssignments.map((row) => ({ ...row, countries: [...row.countries], verticals: [...row.verticals] })); // P12-32 structured seat: exact rows, never merged with the super_admin default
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

/**
 * P12-32 ledger of the `per-role-reach` profile, derived from the per-run probe traces only.
 * A target counts as reached only when every traced run ended on a numeric status that is neither 401 nor 403 (a 5xx counts as reached, like `bucketProbes.reachedService`).
 * `remaining403` lists every probe that ended 403 in any run with its explanation; `explained` is false for a target 403 without a machine-readable code and for any
 * non-target ops/product probe that stayed 403 outside the kept baseline. This block never changes a criterion claim.
 */
export function summariseReach(runs) {
  const targetProbeIds = Object.keys(REACH_RUNG_ORDER);
  const entries = new Map();
  for (const r of runs) for (const t of r?.probeTrace ?? []) { if (!entries.has(t.id)) entries.set(t.id, []); entries.get(t.id).push(t); }
  const reachedOk = (s) => typeof s === 'number' && s !== 401 && s !== 403;
  const targetsReached = []; const targetsStill403 = [];
  for (const id of targetProbeIds) {
    const list = entries.get(id) ?? [];
    const last = list[list.length - 1];
    if (list.length > 0 && list.every((t) => reachedOk(t.status))) targetsReached.push({ id, status: last.status, rung: last.role });
    else {
      const failing = [...list].reverse().find((t) => t.status === 403) ?? last;
      targetsStill403.push({ id, denialCode: failing?.denialCode ?? 'UNEXPLAINED', rung: failing?.role ?? 'UNKNOWN' });
    }
  }
  const remaining403 = []; const seen = new Set();
  for (const r of runs) for (const t of r?.probeTrace ?? []) {
    if (t.status !== 403 || seen.has(t.id)) continue;
    seen.add(t.id);
    const denialCode = t.denialCode ?? 'UNEXPLAINED';
    if (targetProbeIds.includes(t.id)) remaining403.push({ id: t.id, auth: t.auth, denialCode, explanation: explainDenial(denialCode), explained: denialCode !== 'UNEXPLAINED' });
    else if (t.auth === 'none') remaining403.push({ id: t.id, auth: t.auth, denialCode, explanation: 'unauthenticated baseline (kept)', explained: true });
    else if (t.auth === 'patient') remaining403.push({ id: t.id, auth: t.auth, denialCode, explanation: 'patient-bearer probe, outside the ops profile', explained: true });
    else remaining403.push({ id: t.id, auth: t.auth, denialCode, explanation: `non-target ${t.auth} probe stayed 403 outside the target set and the kept baseline (gate not identified)`, explained: false });
  }
  return {
    targetProbeIds, targetsReached, targetsStill403, remaining403,
    allTargetsReached: targetsReached.length === targetProbeIds.length,
    everyRemaining403Explained: remaining403.every((p) => p.explained),
  };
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
    const childEnv = { PATH: env.PATH, HOME: env.HOME, NODE_ENV: 'development', DATABASE_URL: db.url, PORT: String(appPort), KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:9', ...(opts.jitGrantRemote ? { SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:9' } : {}), SEPARATION_PORT_SECRET: randomBytes(24).toString('hex'), OIDC_ISSUER: jwks.origin, OIDC_AUDIENCE: 'kiorly-api', ...(opts.tokens === REACH_PROFILE ? REACH_ENV : {}) }; // P12-32: the six fixed switches reach the child only under per-role-reach
    // V22.5 CP-15 P3 cut-over config is OPT-IN (`--jit-grant-remote`, default OFF): then the Marketplace guard reads JIT grants through the signed jit-grant-owner port instead of
    // querying the PLATFORM-owned controlCenterJitGrant table. No shared owner is reachable in this scratch boot (127.0.0.1:9), so the reader fails closed to zero JIT; base token roles are unchanged.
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
    const perRoleReach = opts.tokens === REACH_PROFILE;
    const walksRungs = perRole || perRoleReach; // old per-role semantics stay exactly the ladder on ops_admin probes
    const tokens = Object.fromEntries(BEARER_CLASSES.map((cls) => [cls, mintSyntheticToken(keys, { issuer: jwks.origin, cls, runIndex: index })]));
    const ladder = walksRungs ? OPS_ROLE_LADDER.map((r) => ({ id: r.role, role: r.role, token: mintSyntheticToken(keys, { issuer: jwks.origin, cls: r.role, runIndex: index, roles: r.roles, stepUp: true, assignments: !!r.assignments }) })) : [];
    const reachRungs = perRoleReach ? REACH_RUNGS.map((r) => ({ id: r.id, role: r.id, token: mintSyntheticToken(keys, { issuer: jwks.origin, cls: r.id, runIndex: index, roles: r.roles, stepUp: true, roleAssignments: r.roleAssignments }) })) : [];
    const reachRungById = new Map(reachRungs.map((r) => [r.id, r]));
    run.tokenProfile = perRoleReach ? REACH_PROFILE : perRole ? 'per-role' : 'legacy';
    run.tokenDigests = perRoleReach
      ? [digest12(tokens.patient), ...ladder.map((r) => digest12(r.token)), ...reachRungs.map((r) => digest12(r.token))]
      : perRole ? [digest12(tokens.patient), ...ladder.map((r) => digest12(r.token))] : BEARER_CLASSES.map((cls) => digest12(tokens[cls]));
    const results = []; const probeTrace = [];
    if (up) {
      for (const p of probes) {
        const logMark = logs.app.length;
        // legacy: one attempt with the class token. per-role: ops_admin probes walk the ladder until a non-403 answer; everything else is one attempt.
        // per-role-reach: a target probe tries its new structured-seat rung first, then the unchanged ladder; other ops probes walk the ladder only.
        const firstReachId = perRoleReach && p.auth === 'ops_admin' ? REACH_RUNG_ORDER[p.id] : undefined;
        const rungs = firstReachId ? [reachRungById.get(firstReachId), ...ladder] : walksRungs && p.auth === 'ops_admin' ? ladder : [{ role: p.auth, token: tokens[p.auth] }];
        const effectiveUrl = `http://127.0.0.1:${appPort}${effectiveProbePath(p, opts.tokens)}`;
        const attempts = []; const rungIds = []; let status = null; let body = ''; let role = rungs[0].role;
        for (const rung of rungs) {
          const headers = { ...HEADERS_JSON };
          if (rung.token) headers.authorization = `Bearer ${rung.token}`;
          if (p.auth === 'product_hmac') headers['x-kiorly-product-key'] = `scratch-${randomBytes(4).toString('hex')}`; // unregistered key: the guard answers 401 after its own lookup
          status = null; body = ''; role = rung.role; rungIds.push(rung.id ?? rung.role);
          try { const r = await deps.fetch(effectiveUrl, { method: p.method, headers, ...(p.method === 'POST' ? { body: '{}' } : {}), signal: AbortSignal.timeout(15000) }); status = r.status; body = (await r.text()).slice(0, 2000); } catch (e) { status = `ERR ${e.name}`; }
          attempts.push(status);
          if (status !== 403) break;
        }
        results.push({ id: p.id, auth: p.auth, status });
        if (opts.probeDrainMs > 0) await deps.sleep(opts.probeDrainMs); // let the child's piped log lines of this probe arrive before the window closes
        probeTrace.push({ id: p.id, auth: p.auth, status, ...(walksRungs && p.auth === 'ops_admin' ? { role, attempts } : {}), ...(perRoleReach && p.auth === 'ops_admin' ? { rungIds } : {}), ...(perRoleReach && status === 403 ? { denialCode: denialCodeOf(status, body) } : {}), relations: relationsInWindow(logs.app.slice(logMark), manifest) });
        logs.app += `\n[http ${effectiveProbePath(p, opts.tokens)}] ${body}\n`;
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
  const o = { out: undefined, runs: undefined, settle: undefined, inRunSettleMs: undefined, probeDrainMs: 150, tokens: 'legacy', image: 'postgres:18', manifest: DEFAULT_MANIFEST, jitGrantRemote: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = argv[++i]; else if (a === '--runs') o.runs = Number(argv[++i]); else if (a === '--settle') o.settle = Number(argv[++i]);
    else if (a === '--in-run-settle-ms') o.inRunSettleMs = Number(argv[++i]); else if (a === '--probe-drain-ms') o.probeDrainMs = Number(argv[++i]); else if (a === '--tokens') { o.tokens = argv[++i]; if (!TOKEN_PROFILES.includes(o.tokens)) throw new Error(`--tokens must be one of ${TOKEN_PROFILES.join(', ')}`); } else if (a === '--jit-grant-remote') o.jitGrantRemote = true; else if (a === '--image') o.image = argv[++i]; else if (a === '--manifest') o.manifest = resolve(argv[++i]);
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
  // P12-32: the per-role-reach probe-list digest is computed from the EFFECTIVE requests (the one overridden URL included); legacy and per-role keep the raw probe-set digest.
  const probeDigest = digest12(probes.map((p) => `${p.method} ${effectiveProbePath(p, opts.tokens)} ${p.auth}`).join('\n'));
  const reachProfileInfo = opts.tokens === REACH_PROFILE ? reachProfile(probes) : null;
  const outFile = resolve(opts.out ?? join(REPO_ROOT, 'ah-c2-three-runs-report.json'));
  const owner = ownerManifest(JSON.parse(deps.readFile(join(API_ROOT, 'boundaries', 'table-database-map.json'))));
  const report = { schema: 'ah-c2-three-runs-authenticated/1', generatedBy: 'scripts/ah-c2/three-runs-authenticated.mjs', repoHead: (() => { try { return deps.sh('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']).trim(); } catch { return 'unknown'; } })(), safety: 'scratch PostgreSQL on 127.0.0.1, JWKS on 127.0.0.1, synthetic subjects, in-memory tokens, no TEST/LIVE/AWS, no secret', manifestDigest: digest12(JSON.stringify(manifest)), probeListDigest: probeDigest, ownedTables: owner.owned.length, nonOwnedTables: Object.keys(owner.nonOwned).length, runsRequested: manifest.runs, settleBetweenRunsSeconds: manifest.settleBetweenRunsSeconds, inRunSettleMs: opts.inRunSettleMs, tokenProfile: opts.tokens, runs: [], labels: ['UNVERIFIED'] };
  if (reachProfileInfo) { report.profile = reachProfileInfo; report.profileDigest = reachProfileInfo.digest; } // new profile only; old-profile reports keep the existing schema
  if (opts.jitGrantRemote) report.jitGrantRemote = { mode: 'P3-remote-unreachable-scratch-owner', env: { SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:9' }, note: 'opt-in V22.5 CP-15 P3 cut-over config: the guard reads JIT grants through the signed jit-grant-owner port; the scratch owner URL is unreachable so every owner read fails closed to zero JIT; this proves the guard path no longer queries controlCenterJitGrant, not live owner elevation' };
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
  if (reachProfileInfo) report.reach = summariseReach(report.runs); // P12-32 ledger, new profile only
  write();
  log(`report: ${outFile}`);
  if (opts.jitGrantRemote) log(`jitGrantRemote=${report.jitGrantRemote.mode} (opt-in --jit-grant-remote; unreachable scratch owner; guards fails closed to zero JIT)`);
  log(`label=${summary.label} runs=${report.runs.length}/${manifest.runs} perRunMissingRelations=${summary.perRunMissingRelationCounts.join(',')} unionMissingRelations=${summary.union.count} unionDigest=${summary.union.digest} probesWithRelations=${summary.probeTrace.probesWithRelations} unattributedRelations=${summary.probeTrace.unattributed.length} inEveryRun=${summary.presentInEveryRun} (a FLOOR; no criterion is claimed)`);
  if (report.reach) log(`reach: targetsReached=${report.reach.targetsReached.length}/${report.reach.targetProbeIds.length} targetsStill403=${report.reach.targetsStill403.length} remaining403=${report.reach.remaining403.length} allTargetsReached=${report.reach.allTargetsReached} everyRemaining403Explained=${report.reach.everyRemaining403Explained}`);
  if (!summary.valid) log(`UNVERIFIED: failed checks: ${Object.entries(summary.checks).filter(([, c]) => !c.ok).map(([k]) => k).join(', ')}`);
  return summary.valid ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(String(e.message ?? e)); process.exitCode = 2; });
}
