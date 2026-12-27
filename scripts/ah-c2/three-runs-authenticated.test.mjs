// Offline tests for the three-run authenticated driver: no docker, no database, no network beyond nothing (every outside dependency is faked).
// Run: node --test scripts/ah-c2/three-runs-authenticated.test.mjs
// Mutation set (each one turns a test red): M1 probe list truncated to 19, M2 a run skipped, M3 a token reused across runs, M4 key pair reused, M5 digest not updated,
// M6 pg log not read, M7 settle below 45 s.
// P12-32 (per-role-reach profile): N-01..N-11 at the end; mutation set R-M1..R-M8 (supply override dropped or leaked to old profiles, a REACH_ENV key dropped or leaked to per-role, new rung moved after the ladder,
// kiorly_sales minted with a marketplace role, reach token digests omitted, probe-list digest left raw, any 403 treated as reached, denial code dropped, H1 super_admin claim row changed) each turns at least one test red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, createVerify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_ROOT, ownerManifest } from './boot-on-owned-only-db.mjs';
import { DEFAULT_MANIFEST, OPS_ROLE_LADDER, REACH_ENV, REACH_MARKET, REACH_PROFILE, REACH_REQUEST_OVERRIDES, REACH_RUNGS, REACH_RUNG_ORDER, TOKEN_PROFILES, assertLocalIssuer, bucketProbes, canonicalJson, denialCodeOf, digest12, effectiveProbePath, explainDenial, main, mintSyntheticToken, newRunKeys, parseArgs, reachProfile, reachRungPlan, relationsInWindow, resolveProbes, startJwksServer, summarise, summariseProbeTrace, summariseReach, validateManifest } from './three-runs-authenticated.mjs';

const manifest = () => JSON.parse(readFileSync(DEFAULT_MANIFEST, 'utf8'));
const probeSet = () => JSON.parse(readFileSync(join(DEFAULT_MANIFEST, '..', 'probe-set.json'), 'utf8'));
const withIds = (m, ids) => ({ ...m, probeIds: ids, probeIdsSha256: createDigest(ids) });
const createDigest = (ids) => createHash('sha256').update(ids.join('\n')).digest('hex');

// ---------------------------------------------------------------- manifest
test('committed manifest: valid, deterministic, 66 probes, 42 bearer-authenticated, the 19 baseline probes kept', () => {
  const m = manifest(); const ps = probeSet();
  assert.deepEqual(validateManifest(m, ps), []);
  const probes = resolveProbes(m, ps);
  assert.equal(probes.length, 66);
  assert.equal(probes.filter((p) => p.auth === 'patient' || p.auth === 'ops_admin').length, 42);
  assert.equal(probes.filter((p) => p.auth === 'none').length, 22);
  assert.equal(m.runs, 3); assert.equal(m.settleBetweenRunsSeconds, 45); assert.ok(m.minBearerProbes >= 40);
  assert.deepEqual(m.probeIds, ps.probes.map((p) => p.id), 'manifest order follows probe-set order');
});

test('M1: a probe list truncated to the 19 unauthenticated baseline probes is refused', () => {
  const m = manifest(); const ps = probeSet();
  const baseline = ps.probes.filter((p) => p.kind === 'existing').map((p) => p.id);
  assert.equal(baseline.length, 19);
  const errs = validateManifest(withIds(m, baseline), ps);
  assert.ok(errs.some((e) => /bearer-authenticated probes.*at least 40/.test(e)), errs.join('|'));
});

test('M1b: dropping 3 bearer probes (39 left) is refused, dropping a lowered minBearerProbes is refused', () => {
  const m = manifest(); const ps = probeSet();
  const bearer = ps.probes.filter((p) => p.auth === 'patient' || p.auth === 'ops_admin').map((p) => p.id);
  const ids = m.probeIds.filter((i) => !bearer.slice(0, 3).includes(i));
  assert.ok(validateManifest(withIds(m, ids), ps).some((e) => /39 bearer/.test(e)));
  assert.ok(validateManifest({ ...m, minBearerProbes: 10 }, ps).some((e) => /minBearerProbes/.test(e)));
});

test('M5: a list edited without its digest is refused; unknown and duplicate ids are refused', () => {
  const m = manifest(); const ps = probeSet();
  assert.ok(validateManifest({ ...m, probeIds: m.probeIds.slice().reverse() }, ps).some((e) => /digest/.test(e)));
  assert.ok(validateManifest(withIds(m, [...m.probeIds, 'no-such-probe']), ps).some((e) => /not in the probe set/.test(e)));
  assert.ok(validateManifest(withIds(m, [...m.probeIds, m.probeIds[0]]), ps).some((e) => /duplicates/.test(e)));
});

test('M7: fewer than 3 runs or a settle below 45 s is refused', () => {
  const m = manifest(); const ps = probeSet();
  assert.ok(validateManifest({ ...m, runs: 2 }, ps).some((e) => /runs 2/.test(e)));
  assert.ok(validateManifest({ ...m, settleBetweenRunsSeconds: 44 }, ps).some((e) => /settleBetweenRunsSeconds/.test(e)));
});

// ---------------------------------------------------------------- synthetic tokens
test('token: ES256 JWT that verifies against its own JWKS, synthetic subject, issuer is the local origin, expires', () => {
  const keys = newRunKeys();
  const t = mintSyntheticToken(keys, { issuer: 'http://127.0.0.1:4999', cls: 'ops_admin', runIndex: 2, nowSec: 1_000_000 });
  const [h, p, s] = t.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url')); const payload = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(header.alg, 'ES256'); assert.equal(header.kid, keys.kid);
  assert.equal(payload.iss, 'http://127.0.0.1:4999'); assert.equal(payload.aud, 'kiorly-api');
  assert.match(payload.sub, /^synthetic-ops_admin-run2-[0-9a-f]{8}$/); assert.match(payload.email, /@example\.invalid$/);
  assert.deepEqual(payload.kx_roles, ['kiorly_admin']); assert.equal(payload.exp - payload.iat, 600);
  const pub = createPublicKey({ key: keys.jwks.keys[0], format: 'jwk' });
  assert.equal(createVerify('SHA256').update(`${h}.${p}`).verify({ key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), true);
  assert.equal(createVerify('SHA256').update(`${h}.${p}x`).verify({ key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), false);
  assert.equal(JSON.stringify(keys.jwks).includes('"d"'), false, 'the JWKS carries no private component');
});

test('M3/M4: two mints differ, two runs have different keys, patient role differs from ops role', () => {
  const k1 = newRunKeys(); const k2 = newRunKeys();
  assert.notEqual(k1.kid, k2.kid); assert.notEqual(JSON.stringify(k1.jwks), JSON.stringify(k2.jwks));
  const a = mintSyntheticToken(k1, { issuer: 'http://127.0.0.1:1', cls: 'patient', runIndex: 1 }); const b = mintSyntheticToken(k1, { issuer: 'http://127.0.0.1:1', cls: 'patient', runIndex: 1 });
  assert.notEqual(a, b);
  assert.deepEqual(JSON.parse(Buffer.from(a.split('.')[1], 'base64url')).kx_roles, ['patient']);
});

test('issuer guard accepts only a 127.0.0.1 http origin', () => {
  assert.ok(assertLocalIssuer('http://127.0.0.1:4500'));
  for (const bad of ['https://127.0.0.1:1', 'http://localhost:1', 'http://example.com', 'http://10.0.0.1:1', 'http://127.0.0.1.nip.io', 'nope']) assert.throws(() => assertLocalIssuer(bad), /refused/);
});

test('JWKS server answers /jwks on 127.0.0.1 only and 404 elsewhere', async () => {
  const keys = newRunKeys(); const s = await startJwksServer(keys.jwks);
  try {
    assert.match(s.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const ok = await fetch(`${s.origin}/jwks`); assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), keys.jwks);
    assert.equal((await fetch(`${s.origin}/other`)).status, 404);
  } finally { await s.close(); }
});

// ---------------------------------------------------------------- the union and the checks
const run = (index, relations, over = {}) => ({ index, booted: true, relations, columns: 0, postgresLogRead: true, probeDigest: 'p1', bearerProbes: 42, tokenDigests: [`pt${index}`, `op${index}`], keyDigest: `k${index}`, probes: 66, ...over });
const M = () => ({ runs: 3, minBearerProbes: 40 });

test('union and per-run counts: runs of 3, 7 and 8 relations with overlap', () => {
  const s = summarise([run(1, ['A', 'B', 'C']), run(2, ['A', 'B', 'C', 'D', 'E', 'F', 'G']), run(3, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])], M());
  assert.equal(s.valid, true); assert.equal(s.label, 'MEASURED-SCRATCH');
  assert.deepEqual(s.perRunMissingRelationCounts, [3, 7, 8]);
  assert.equal(s.union.count, 8); assert.equal(s.presentInEveryRun, 3); assert.deepEqual(s.presentInSomeRunsOnly, ['D', 'E', 'F', 'G', 'H']);
  assert.equal(s.union.digest, digest12('A,B,C,D,E,F,G,H'));
});

test('M8: the union is over ALL runs, not the largest or the last (runs 2, 1 and 1 relations, all different)', () => {
  const s = summarise([run(1, ['A', 'B']), run(2, ['C']), run(3, ['D'])], M());
  assert.equal(s.union.count, 4); assert.deepEqual(s.union.relations, ['A', 'B', 'C', 'D']); assert.equal(s.presentInEveryRun, 0);
  assert.deepEqual(s.perRunMissingRelationCounts, [2, 1, 1]);
});

test('a measurement never claims a criterion: criterionClaim NONE, floor wording, no MET', () => {
  const s = summarise([run(1, []), run(2, []), run(3, [])], M());
  assert.equal(s.valid, true); assert.equal(s.union.count, 0); assert.equal(s.criterionClaim, 'NONE'); assert.equal(s.scope, 'FLOOR, not a total');
  assert.ok(!JSON.stringify(s).includes('"met"') && s.note.includes('never marked MET here'));
});

test('M2: a skipped run (2 of 3) is UNVERIFIED', () => {
  const s = summarise([run(1, ['A']), run(3, ['A'])], M());
  assert.equal(s.valid, false); assert.equal(s.label, 'UNVERIFIED'); assert.equal(s.checks.runCount.ok, false);
});

test('M2b: a run repeated under another number (1,1,2) is UNVERIFIED', () => {
  assert.equal(summarise([run(1, ['A']), run(1, ['A'], { tokenDigests: ['x', 'y'], keyDigest: 'k9' }), run(2, ['A'])], M()).checks.runIndexesDistinct.ok, false);
});

test('M3: a token reused across runs is UNVERIFIED', () => {
  const s = summarise([run(1, ['A']), run(2, ['A'], { tokenDigests: ['pt1', 'op2'] }), run(3, ['A'])], M());
  assert.equal(s.valid, false); assert.equal(s.checks.tokensNotReused.ok, false);
});

test('M4: a key pair reused across runs is UNVERIFIED', () => {
  const s = summarise([run(1, ['A']), run(2, ['A'], { keyDigest: 'k1' }), run(3, ['A'])], M());
  assert.equal(s.valid, false); assert.equal(s.checks.keysNotReused.ok, false);
});

test('M6 and the rest: a run that did not boot, an unread pg log, a different probe list, fewer than 40 bearer probes are each UNVERIFIED', () => {
  for (const [name, over] of [['allBooted', { booted: false }], ['postgresLogReadEveryRun', { postgresLogRead: false }], ['sameProbeListEveryRun', { probeDigest: 'other' }], ['bearerProbesEveryRun', { bearerProbes: 19 }]]) {
    const s = summarise([run(1, ['A']), run(2, ['A'], over), run(3, ['A'])], M());
    assert.equal(s.valid, false, name); assert.equal(s.checks[name].ok, false, name); assert.equal(s.label, 'UNVERIFIED');
  }
});

test('probe buckets count statuses and the bearer probes that passed the authentication guard', () => {
  const b = bucketProbes([{ auth: 'none', status: 200 }, { auth: 'patient', status: 200 }, { auth: 'patient', status: 401 }, { auth: 'ops_admin', status: 403 }, { auth: 'ops_admin', status: 500 }, { auth: 'ops_admin', status: 'ERR X' }, { auth: 'patient', status: 404 }]);
  assert.deepEqual([b.total, b.bearer, b.authAccepted, b.status2xx, b.status401, b.status403, b.status404, b.status5xx, b.noAnswer], [7, 6, 4, 2, 1, 1, 1, 1, 1]);
});

// ---------------------------------------------------------------- main() with every outside dependency faked
const NON_OWNED = Object.keys(ownerManifest(JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'))).nonOwned);

function fakeWorld({ perRunMissing = [['PolicySetting'], ['PolicySetting', 'FlagValue'], ['PolicySetting', 'MessageLog', 'FlagValue']], pgLogThrows = false, prerequisites = true, emitByPath = null, statusFor = null, bodyFor = null } = {}) {
  const calls = { sleeps: [], authHeaders: [], rmed: [], spawned: 0, paths: [], urls: [], spawnEnvs: [], jwks: 0, sh: [] }; let child;
  const deps = {
    log: (m) => { calls.logs.push(m); },
    exists: () => prerequisites,
    sh: (cmd, args, opts) => {
      calls.sh.push([cmd, ...args]);
      if (cmd === 'docker' && args[0] === 'info') { if (!prerequisites) throw new Error('no docker'); return '29.0'; }
      if (cmd === 'docker' && args[0] === 'rm') { calls.rmed.push(args[2]); return ''; }
      if (cmd === 'git') return 'abc123\n';
      return 'CREATE TABLE x();';
    },
    spawn: (_cmd, _args, opts) => { calls.spawned++; calls.spawnEnvs.push(opts?.env ? { ...opts.env } : null); const c = new EventEmitter(); child = c; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.exitCode = null; c.kill = () => {}; return c; },
    fetch: async (url, init = {}) => {
      const u = new URL(url); const path = u.pathname; const search = u.search; calls.paths.push(path); calls.urls.push(url);
      const auth = init.headers?.authorization; if (auth) calls.authHeaders.push(auth.slice(7));
      const idx = calls.spawned - 1;
      if (emitByPath?.[path]) child.stdout.emit('data', emitByPath[path].map((r) => `The table \`public.${r}\` does not exist in the current database.\n`).join(''));
      const claims = auth ? JSON.parse(Buffer.from(auth.slice(7).split('.')[1], 'base64url')) : null;
      const status = statusFor ? statusFor(path, claims, search) : path.startsWith('/api/v1/admin') ? 403 : 200;
      const body = bodyFor ? bodyFor(path, claims, status, search) : !emitByPath && path === '/api/v1/markets' ? perRunMissing[idx].map((r) => `The table \`public.${r}\` does not exist in the current database.`).join('\n') : '{}';
      return { status, text: async () => body };
    },
    sleep: async (ms) => { calls.sleeps.push(ms); },
    freePort: async () => 5000 + calls.spawned,
    startScratchDatabase: async () => ({ name: `kx-fake-${calls.spawned}`, port: 5999, url: 'postgresql://postgres:x@127.0.0.1:5999/owned?schema=public' }),
    readPgLog: () => { if (pgLogThrows) throw new Error('docker logs failed'); return '2026-12-27 LOG: database system is ready'; },
    startJwks: async (jwks) => { calls.jwks++; return { origin: `http://127.0.0.1:${4000 + calls.jwks}`, close: async () => {} }; },
  };
  calls.logs = [];
  return { calls, deps };
}

async function runMain(world, extra = [], env = { PATH: '/usr/bin' }) {
  const out = join(mkdtempSync(join(tmpdir(), 'w718-')), 'r.json');
  const code = await main(['--out', out, '--in-run-settle-ms', '0', ...extra], env, world.deps);
  return { code, report: JSON.parse(readFileSync(out, 'utf8')) };
}

test('main: 3 runs, 45 s settle twice between runs, 66 probes per run, 42 bearer, union of the per-run relations, MEASURED-SCRATCH, no MET', async () => {
  const w = fakeWorld(); const { code, report } = await runMain(w);
  assert.equal(code, 0);
  assert.equal(report.runs.length, 3); assert.equal(w.calls.spawned, 3);
  assert.deepEqual(w.calls.sleeps.filter((ms) => ms === 45000), [45000, 45000], 'a 45 s settle before run 2 and before run 3, none before run 1');
  assert.deepEqual(report.runs.map((r) => r.probeBuckets.total), [66, 66, 66]);
  assert.deepEqual(report.runs.map((r) => r.probeBuckets.bearer), [42, 42, 42]);
  assert.deepEqual(report.summary.perRunMissingRelationCounts, [1, 2, 3]);
  assert.deepEqual(report.summary.union.relations, ['FlagValue', 'MessageLog', 'PolicySetting']);
  assert.equal(report.summary.presentInEveryRun, 1);
  assert.deepEqual(report.labels, ['MEASURED-SCRATCH']); assert.equal(report.summary.criterionClaim, 'NONE');
  assert.ok(!('criterion' in report) && !JSON.stringify(report).includes('"met"'));
  assert.deepEqual(w.calls.rmed.sort(), ['kx-fake-0', 'kx-fake-1', 'kx-fake-2']);
});

test('main: tokens are fresh per run (6 distinct bearer values over 3 runs x 2 classes), never in the report, never in the printed lines', async () => {
  const w = fakeWorld(); const { report } = await runMain(w);
  const tokens = [...new Set(w.calls.authHeaders)];
  assert.equal(tokens.length, 6);
  const text = JSON.stringify(report) + w.calls.logs.join('\n');
  for (const t of tokens) { assert.ok(!text.includes(t), 'token leaked'); assert.ok(!text.includes(t.split('.')[2]), 'signature leaked'); }
  assert.equal(new Set(report.runs.flatMap((r) => r.tokenDigests)).size, 6);
  assert.equal(new Set(report.runs.map((r) => r.keyDigest)).size, 3);
  assert.deepEqual(w.calls.paths.filter((p) => p === '/api/v1/health/live').length > 0, true);
});

test('main prints counts and digests only: no relation name, no token', async () => {
  const w = fakeWorld(); await runMain(w);
  const printed = w.calls.logs.join('\n');
  for (const n of ['PolicySetting', 'FlagValue', 'MessageLog', 'Bearer']) assert.ok(!printed.includes(n), n);
  assert.match(printed, /unionMissingRelations=3 unionDigest=[0-9a-f]{12}/);
  assert.match(printed, /perRunMissingRelations=1,2,3/);
  assert.match(printed, /a FLOOR; no criterion is claimed/);
});

test('M1 at the driver: a manifest truncated to 19 probes exits 2 before docker is touched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w718m-'));
  const ps = probeSet(); writeFileSync(join(dir, 'probe-set.json'), JSON.stringify(ps));
  const ids = ps.probes.filter((p) => p.kind === 'existing').map((p) => p.id);
  writeFileSync(join(dir, 'm.json'), JSON.stringify(withIds(manifest(), ids)));
  const w = fakeWorld(); const code = await main(['--manifest', join(dir, 'm.json'), '--out', join(dir, 'r.json')], { PATH: '/x' }, w.deps);
  assert.equal(code, 2); assert.equal(w.calls.sh.length, 0); assert.equal(w.calls.spawned, 0);
  assert.match(w.calls.logs.join('\n'), /at least 40/);
});

test('M2 at the driver: --runs 2 and --settle 30 are refused (cannot lower the bar from the command line)', async () => {
  for (const args of [['--runs', '2'], ['--settle', '30']]) {
    const w = fakeWorld(); const code = await main([...args, '--out', join(mkdtempSync(join(tmpdir(), 'w718x-')), 'r.json')], { PATH: '/x' }, w.deps);
    assert.equal(code, 2, args.join(' ')); assert.equal(w.calls.spawned, 0);
  }
});

test('main refuses a remote DATABASE_URL in the caller environment', async () => {
  await assert.rejects(() => main(['--out', '/dev/null'], { DATABASE_URL: 'postgresql://u:p@prod.example.com/d' }, fakeWorld().deps), /refused/);
});

test('main: prerequisites missing gives exit 3, UNVERIFIED, no run', async () => {
  const w = fakeWorld({ prerequisites: false }); const { code, report } = await runMain(w);
  assert.equal(code, 3); assert.deepEqual(report.labels, ['UNVERIFIED']); assert.equal(report.runs.length, 0); assert.equal(w.calls.spawned, 0);
});

test('M6 at the driver: an unreadable PostgreSQL log makes the measurement UNVERIFIED with exit 1', async () => {
  const w = fakeWorld({ pgLogThrows: true }); const { code, report } = await runMain(w);
  assert.equal(code, 1); assert.deepEqual(report.labels, ['UNVERIFIED']); assert.equal(report.summary.checks.postgresLogReadEveryRun.ok, false);
  assert.match(w.calls.logs.join('\n'), /UNVERIFIED: failed checks: postgresLogReadEveryRun/);
});

// ---------------------------------------------------------------- H2: probe-to-status and probe-to-relations
const tableLine = (r) => `The table \`public.${r}\` does not exist in the current database.`;
const owner = () => ownerManifest(JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8')));

test('H2: relationsInWindow is sorted, unique, names only, and empty for text without a missing relation', () => {
  const o = owner();
  assert.deepEqual(relationsInWindow(`${tableLine('PolicySetting')}\n${tableLine('FlagValue')}\n${tableLine('PolicySetting')}`, o), ['FlagValue', 'PolicySetting']);
  assert.deepEqual(relationsInWindow('GET /x 200\nall good', o), []);
});

test('H2: each probe keeps its own status and only the relations logged in its window; a relation logged by no probe stays unattributed', async () => {
  const w = fakeWorld({ emitByPath: { '/api/v1/markets': ['FlagValue', 'ControlState'], '/api/v1/admin/policy': ['PolicySetting'] }, perRunMissing: [[], [], []] });
  const { code, report } = await runMain(w);
  assert.equal(code, 0);
  const t = report.summary.probeTrace; const byId = Object.fromEntries(t.probes.map((p) => [p.id, p]));
  const marketsId = resolveProbes(manifest(), probeSet()).find((p) => p.path === '/api/v1/markets').id;
  const policyId = resolveProbes(manifest(), probeSet()).find((p) => p.path === '/api/v1/admin/policy').id;
  assert.deepEqual(byId[marketsId].relations, ['ControlState', 'FlagValue']);
  assert.deepEqual(byId[marketsId].statuses, [200, 200, 200]); assert.equal(byId[marketsId].statusStable, true);
  assert.deepEqual(byId[policyId].relations, ['PolicySetting']); assert.deepEqual(byId[policyId].statuses, [403, 403, 403]);
  assert.deepEqual(t.relationToProbes, { ControlState: [marketsId], FlagValue: [marketsId], PolicySetting: [policyId] });
  assert.equal(t.probesWithRelations, 2); assert.deepEqual(t.unattributed, []);
  assert.equal(t.probes.length, 66); assert.deepEqual(t.probes.map((p) => p.id), manifest().probeIds, 'manifest order, deterministic');
  assert.equal(t.attribution, 'window');
  assert.equal(report.runs[0].probeTrace.length, 66);
});

test('H2 regression: the trace does not change the union, its digest or the per-run counts (same fixture, with and without per-probe log windows)', async () => {
  const a = await runMain(fakeWorld());                       // relations only in the response body (before H2 these were the only source)
  const b = await runMain(fakeWorld({ emitByPath: { '/api/v1/markets': ['PolicySetting', 'FlagValue', 'MessageLog'] }, perRunMissing: [[], [], []] }));
  assert.equal(a.report.summary.union.digest, digest12('FlagValue,MessageLog,PolicySetting'));
  assert.equal(b.report.summary.union.digest, a.report.summary.union.digest);
  assert.deepEqual(a.report.summary.union.relations, b.report.summary.union.relations);
});

test('H2: a union relation seen only outside the probe windows (body-only here) is listed as unattributed, never invented for a probe', async () => {
  const { report } = await runMain(fakeWorld());
  assert.deepEqual(report.summary.probeTrace.unattributed, ['FlagValue', 'MessageLog', 'PolicySetting']);
  assert.equal(report.summary.probeTrace.probesWithRelations, 0);
});

test('H2: the trace and the printed line carry no token, no body, no relation name; --probe-drain-ms 0 skips the drain sleeps', async () => {
  const w = fakeWorld({ emitByPath: { '/api/v1/markets': ['FlagValue'] }, perRunMissing: [[], [], []] }); const { report } = await runMain(w, ['--probe-drain-ms', '0']);
  const tokens = [...new Set(w.calls.authHeaders)];
  const text = JSON.stringify(report) + w.calls.logs.join('\n');
  for (const t of tokens) assert.ok(!text.includes(t));
  assert.ok(!w.calls.logs.join('\n').includes('FlagValue'));
  assert.ok(!w.calls.sleeps.includes(150)); assert.match(w.calls.logs.join('\n'), /probesWithRelations=1 unattributedRelations=0/);
  const w2 = fakeWorld(); await runMain(w2); assert.ok(w2.calls.sleeps.filter((ms) => ms === 150).length >= 66 * 3);
});

test('H2: a status that differs between runs is reported as unstable, not averaged', () => {
  const mk = (i, st) => ({ index: i, probeTrace: [{ id: 'a', auth: 'patient', status: st, relations: st === 500 ? ['X'] : [] }] });
  const t = summariseProbeTrace([mk(1, 200), mk(2, 500), mk(3, 200)], ['X']);
  assert.deepEqual(t.probes[0], { id: 'a', auth: 'patient', statuses: [200, 500, 200], statusStable: false, relations: ['X'] });
  assert.deepEqual(t.relationToProbes, { X: ['a'] }); assert.deepEqual(t.unattributed, []);
  assert.deepEqual(summariseProbeTrace([{ index: 1 }], ['X']).probes, [], 'runs without a trace (older reports) give an empty trace, no crash');
});

// ---------------------------------------------------------------- H1: per-role staff tokens
const claimsOf = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url'));

test('H1: a staff rung carries the roles, the fresh MFA step-up and cognito:groups of the app test helper; super_admin also the role assignment; legacy stays as before', () => {
  const k = newRunKeys(); const base = { issuer: 'http://127.0.0.1:1', runIndex: 1, nowSec: 5_000_000 };
  const legacy = claimsOf(mintSyntheticToken(k, { ...base, cls: 'ops_admin' }));
  assert.deepEqual(legacy.kx_roles, ['kiorly_admin']); assert.ok(!('acr' in legacy) && !('cognito:groups' in legacy) && !('kx_role_assignments' in legacy));
  const fin = claimsOf(mintSyntheticToken(k, { ...base, cls: 'finance', roles: ['ops_admin', 'finance'], stepUp: true }));
  assert.deepEqual(fin.kx_roles, ['ops_admin', 'finance']); assert.deepEqual(fin['cognito:groups'], ['ops_admin', 'finance']);
  assert.equal(fin.acr, 'urn:kiorly:acr:mfa'); assert.deepEqual(fin.amr, ['otp', 'totp', 'mfa']); assert.equal(fin.auth_time, 5_000_000); assert.ok(!('kx_role_assignments' in fin));
  assert.match(fin.email, /@example\.invalid$/); assert.match(fin.sub, /^synthetic-finance-run1-/);
  const sup = claimsOf(mintSyntheticToken(k, { ...base, cls: 'super_admin', roles: ['super_admin', 'ops_admin'], stepUp: true, assignments: true }));
  assert.deepEqual(sup.kx_role_assignments, [{ role: 'super_admin', productScope: '*', countries: ['*'], verticals: ['*'] }]);
});

test('H1: the ladder is least privilege first, unique, names only roles of Docs/INTERNAL_ROLES.md, and never the legacy kiorly_admin', () => {
  assert.deepEqual(OPS_ROLE_LADDER.map((r) => r.role), ['ops_admin', 'finance', 'support', 'marketplace_super_admin', 'super_admin']);
  assert.equal(new Set(OPS_ROLE_LADDER.map((r) => r.role)).size, OPS_ROLE_LADDER.length);
  const docs = readFileSync(join(API_ROOT, '..', '..', 'Docs', 'INTERNAL_ROLES.md'), 'utf8');
  for (const r of OPS_ROLE_LADDER.flatMap((x) => x.roles)) assert.ok(docs.includes(`\`${r}\``), `${r} is not a documented role`);
  assert.ok(!OPS_ROLE_LADDER.some((r) => r.roles.includes('kiorly_admin')));
});

test('H1: per-role walks the ladder only on 403, stops at the first non-403, records role and attempts, and lifts reachedService over legacy', async () => {
  const statusFor = (path, c) => {
    if (!path.startsWith('/api/v1/admin')) return 200;
    const r = c?.kx_roles ?? [];
    if (path === '/api/v1/admin/channels') return r.includes('ops_admin') && c.acr ? 200 : 403;      // first rung is enough
    if (path === '/api/v1/admin/policy') return r.includes('finance') ? 500 : 403;                      // second rung, a service error (5xx still counts as reached)
    if (path === '/api/v1/admin/commissions/marketplace') return r.includes('super_admin') ? 200 : 403;  // last rung
    return 403;                                                                                         // never reachable
  };
  const legacy = await runMain(fakeWorld({ statusFor }));
  const pr = await runMain(fakeWorld({ statusFor }), ['--tokens', 'per-role']);
  assert.equal(legacy.report.tokenProfile, 'legacy'); assert.equal(pr.report.tokenProfile, 'per-role');
  assert.deepEqual(legacy.report.runs.map((r) => r.probeBuckets.reachedService), [19, 19, 19], 'legacy: 17 patient probes plus the 2 ops probes outside /admin reach a service');
  assert.deepEqual(pr.report.runs.map((r) => r.probeBuckets.reachedService), [22, 22, 22]);
  const tr = Object.fromEntries(pr.report.runs[0].probeTrace.map((t) => [t.path ?? t.id, t]));
  const id = (path) => resolveProbes(manifest(), probeSet()).find((p) => p.path === path).id;
  assert.deepEqual([tr[id('/api/v1/admin/channels')].role, tr[id('/api/v1/admin/channels')].attempts], ['ops_admin', [200]]);
  assert.deepEqual([tr[id('/api/v1/admin/policy')].role, tr[id('/api/v1/admin/policy')].attempts, tr[id('/api/v1/admin/policy')].status], ['finance', [403, 500], 500]);
  assert.deepEqual([tr[id('/api/v1/admin/commissions/marketplace')].role, tr[id('/api/v1/admin/commissions/marketplace')].attempts.length], ['super_admin', 5]);
  assert.deepEqual(tr[id('/api/v1/admin/approvals')].attempts, [403, 403, 403, 403, 403]); assert.equal(tr[id('/api/v1/admin/approvals')].status, 403);
  assert.ok(!('attempts' in tr[id('/api/v1/me/profile')]), 'patient probes are one attempt, no ladder');
  assert.equal(pr.report.runs[0].probeBuckets.total, 66); assert.equal(pr.report.runs[0].probeBuckets.bearer, 42);
  assert.equal(pr.report.summary.valid, true); assert.equal(pr.report.summary.criterionClaim, 'NONE');
});

test('H1: per-role tokens are fresh per run, none appears in the report or the printed lines, and the checks still pass', async () => {
  const w = fakeWorld(); const { code, report } = await runMain(w, ['--tokens', 'per-role']);
  assert.equal(code, 0);
  const tokens = [...new Set(w.calls.authHeaders)];
  assert.ok(tokens.length >= 3 * 6, `expected 6 distinct tokens per run, got ${tokens.length}`);
  const text = JSON.stringify(report) + w.calls.logs.join('\n');
  for (const t of tokens) { assert.ok(!text.includes(t)); assert.ok(!text.includes(t.split('.')[2])); }
  assert.deepEqual(report.runs.map((r) => r.tokenDigests.length), [6, 6, 6]);
  assert.equal(new Set(report.runs.flatMap((r) => r.tokenDigests)).size, 18);
});

test('H1: an unknown --tokens value is refused; legacy is the default (an H2-only run keeps the earlier token shape)', async () => {
  await assert.rejects(() => main(['--tokens', 'admin', '--out', '/dev/null'], { PATH: '/x' }, fakeWorld().deps), /--tokens must be one of/);
  const w = fakeWorld(); await runMain(w);
  assert.ok(w.calls.authHeaders.every((t) => !('acr' in claimsOf(t))), 'legacy tokens carry no step-up claims');
});

// ---------------------------------------------------------------- P12-32: opt-in per-role-reach profile (offline; no docker, DB or network)
const P_TARGETS = ['admin-passport-v2-hub-contracts', 'admin-passport-scale-supply', 'admin-growth-activity-policies', 'admin-cms-dam-catalogue'];
const P_PATHS = {
  hub: '/api/v1/admin/passport-v2/hub/contracts',
  supply: '/api/v1/admin/passport-scale/supply/report',
  activity: '/api/v1/admin/internal/control-center/activity-policies/defaults',
  cms: '/api/v1/admin/internal/control-center/cms/dam/catalogue',
};
const traceOf = (run, id) => run.probeTrace.find((t) => t.id === id);
const seatOf = (c) => (Array.isArray(c?.kx_role_assignments) ? c.kx_role_assignments[0] : null);
const seatIs = (c, role, productScope, country = REACH_MARKET) => { const s = seatOf(c); return !!s && s.role === role && s.productScope === productScope && s.countries?.length === 1 && s.countries[0] === country; };

test('P12-32 N-01: per-role-reach is an opt-in third token profile; default stays legacy; unknown refused; H1 ladder unchanged', () => {
  assert.deepEqual(TOKEN_PROFILES, ['legacy', 'per-role', 'per-role-reach']);
  assert.equal(parseArgs([]).tokens, 'legacy');
  assert.equal(parseArgs(['--tokens', 'per-role']).tokens, 'per-role');
  assert.equal(parseArgs(['--tokens', 'per-role-reach']).tokens, 'per-role-reach');
  assert.throws(() => parseArgs(['--tokens', 'reach']), /--tokens must be one of legacy, per-role, per-role-reach/);
  assert.deepEqual(OPS_ROLE_LADDER, [
    { role: 'ops_admin', roles: ['ops_admin'] },
    { role: 'finance', roles: ['ops_admin', 'finance'] },
    { role: 'support', roles: ['ops_admin', 'support'] },
    { role: 'marketplace_super_admin', roles: ['marketplace_super_admin'] },
    { role: 'super_admin', roles: ['super_admin', 'ops_admin'], assignments: true },
  ]);
  assert.equal(REACH_PROFILE, 'per-role-reach'); assert.equal(REACH_MARKET, 'EG');
  assert.deepEqual(REACH_RUNG_ORDER, {
    'admin-passport-v2-hub-contracts': 'ops_admin@EG',
    'admin-passport-scale-supply': 'ops_admin@EG',
    'admin-growth-activity-policies': 'kiorly_sales@business',
    'admin-cms-dam-catalogue': 'marketing@cms',
  });
  assert.deepEqual(Object.keys(REACH_RUNG_ORDER), P_TARGETS);
  assert.equal(Object.keys(REACH_REQUEST_OVERRIDES).length, 1);
  assert.equal(REACH_REQUEST_OVERRIDES['admin-passport-scale-supply']({ path: '/x' }), '/x?markets=EG');
});

test('P12-32 N-02: the three structured-seat rungs mint one role family, fresh step-up, synthetic subject and the exact seat rows', () => {
  const k = newRunKeys(); const base = { issuer: 'http://127.0.0.1:1', runIndex: 2, nowSec: 7_000_000 };
  assert.deepEqual(REACH_RUNGS.map((r) => r.id), ['ops_admin@EG', 'kiorly_sales@business', 'marketing@cms']);
  for (const r of REACH_RUNGS) {
    const c = claimsOf(mintSyntheticToken(k, { ...base, cls: r.id, roles: r.roles, stepUp: true, roleAssignments: r.roleAssignments }));
    assert.deepEqual(c.kx_roles, r.roles); assert.deepEqual(c['cognito:groups'], r.roles);
    assert.deepEqual(c.kx_role_assignments, r.roleAssignments); assert.equal(c.kx_role_assignments.length, 1);
    assert.equal(c.acr, 'urn:kiorly:acr:mfa'); assert.deepEqual(c.amr, ['otp', 'totp', 'mfa']); assert.equal(c.auth_time, 7_000_000);
    assert.ok(c.sub.startsWith(`synthetic-${r.id}-run2-`)); assert.match(c.email, /@example\.invalid$/);
    assert.equal(new Set(c.kx_roles).size, 1, 'one role family per token');
  }
  const byId = Object.fromEntries(REACH_RUNGS.map((r) => [r.id, r]));
  assert.deepEqual(byId['ops_admin@EG'].roleAssignments, [{ role: 'ops_admin', productScope: 'marketplace', countries: ['EG'], verticals: ['*'] }]);
  assert.deepEqual(byId['kiorly_sales@business'].roleAssignments, [{ role: 'kiorly_sales', productScope: 'business', countries: ['EG'], verticals: ['*'] }]);
  assert.deepEqual(byId['marketing@cms'].roleAssignments, [{ role: 'marketing', productScope: 'marketplace', countries: ['EG'], verticals: ['*'] }]);
  const docs = readFileSync(join(API_ROOT, '..', '..', 'Docs', 'INTERNAL_ROLES.md'), 'utf8');
  for (const role of REACH_RUNGS.flatMap((r) => r.roles)) assert.ok(docs.includes(`\`${role}\``), `${role} is not a documented role`);
  assert.equal(JSON.stringify(k.jwks).includes('"d"'), false, 'the JWKS carries no private component');
  assert.deepEqual(REACH_ENV, { PASSPORT_V2_HUB_ENABLED: 'true', PASSPORT_SUPPLY_INTELLIGENCE_ENABLED: 'true', CONTROL_CENTER_ACTIVITY_POLICY_ENABLED: 'true', CONTROL_CENTER_CMS_PUBLISH_ENABLED: 'true', CONTROL_CENTER_MARKETS: 'EG', JOBS_ENABLED: 'false' });
  // the H1 default super_admin claim row is still exactly the old one
  const sup = claimsOf(mintSyntheticToken(k, { ...base, cls: 'super_admin', roles: ['super_admin', 'ops_admin'], stepUp: true, assignments: true }));
  assert.deepEqual(sup.kx_role_assignments, [{ role: 'super_admin', productScope: '*', countries: ['*'], verticals: ['*'] }]);
});

test('P12-32 N-03: per-role and legacy are unchanged: no reach env key reaches the child, no request gains a query, 6/2 token digests per run, old trace shape', async () => {
  const w = fakeWorld(); const { code, report } = await runMain(w, ['--tokens', 'per-role']);
  assert.equal(code, 0); assert.equal(report.tokenProfile, 'per-role');
  for (const env of w.calls.spawnEnvs) for (const k of Object.keys(REACH_ENV)) assert.ok(!(k in env), `reach env ${k} leaked into per-role`);
  const allowedPaths = new Set([...resolveProbes(manifest(), probeSet()).map((p) => p.path), '/api/v1/health/live']);
  for (const u of w.calls.urls) { const x = new URL(u); assert.equal(x.search, '', 'per-role gained a query'); assert.ok(allowedPaths.has(x.pathname), `unexpected URL ${x.pathname}`); }
  assert.ok(w.calls.urls.length >= 3 * 67, 'at least one fetch per probe per run plus health');
  assert.deepEqual(report.runs.map((r) => r.tokenDigests.length), [6, 6, 6]);
  assert.equal(new Set(report.runs.flatMap((r) => r.tokenDigests)).size, 18);
  assert.equal(new Set(w.calls.authHeaders).size, 18);
  const opsTraces = report.runs[0].probeTrace.filter((t) => t.auth === 'ops_admin');
  assert.equal(opsTraces.length, 25);
  assert.ok(opsTraces.every((t) => Array.isArray(t.attempts) && t.attempts.length >= 1 && t.attempts.length <= 5));
  assert.ok(opsTraces.every((t) => !('rungIds' in t) && !('denialCode' in t)), 'new trace fields only under per-role-reach');
  assert.ok(report.runs[0].probeTrace.every((t) => !('rungIds' in t) && !('denialCode' in t)));
  assert.ok(!('profile' in report) && !('profileDigest' in report) && !('reach' in report), 'per-role report schema unchanged');
  const lw = fakeWorld(); const l = await runMain(lw);
  for (const env of lw.calls.spawnEnvs) for (const k of Object.keys(REACH_ENV)) assert.ok(!(k in env), `reach env ${k} leaked into legacy`);
  for (const u of lw.calls.urls) { const x = new URL(u); assert.equal(x.search, '', 'legacy gained a query'); assert.ok(allowedPaths.has(x.pathname), `unexpected URL ${x.pathname}`); }
  assert.deepEqual(l.report.runs.map((r) => r.tokenDigests.length), [2, 2, 2]);
  assert.ok(!('profile' in l.report) && !('profileDigest' in l.report) && !('reach' in l.report), 'legacy report schema unchanged');
});

test('P12-32 N-04: per-role-reach sets exactly the six fixed scratch switches in the child env; old profiles get none; caller env cannot inject values', async () => {
  assert.deepEqual(Object.keys(REACH_ENV).sort(), ['CONTROL_CENTER_ACTIVITY_POLICY_ENABLED', 'CONTROL_CENTER_CMS_PUBLISH_ENABLED', 'CONTROL_CENTER_MARKETS', 'JOBS_ENABLED', 'PASSPORT_SUPPLY_INTELLIGENCE_ENABLED', 'PASSPORT_V2_HUB_ENABLED']);
  const w = fakeWorld(); const { code, report } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0); assert.equal(report.tokenProfile, REACH_PROFILE);
  assert.equal(w.calls.spawnEnvs.length, 3);
  for (const env of w.calls.spawnEnvs) {
    for (const [k, v] of Object.entries(REACH_ENV)) assert.equal(env[k], v, k);
    assert.equal('CONTROL_CENTER_ENABLED' in env, false, 'the control-center kill switch is not touched');
    assert.equal(env.NODE_ENV, 'development'); assert.equal(env.KIORLY_SERVICE_ROLE, 'marketplace');
  }
  // a caller environment with different values does not change or widen the fixed profile constants
  const w2 = fakeWorld();
  await runMain(w2, ['--tokens', 'per-role-reach'], { PATH: '/usr/bin', PASSPORT_V2_HUB_ENABLED: 'false', CONTROL_CENTER_MARKETS: 'US', JOBS_ENABLED: 'true' });
  assert.equal(w2.calls.spawnEnvs.length, 3);
  for (const env of w2.calls.spawnEnvs) { assert.equal(env.PASSPORT_V2_HUB_ENABLED, 'true'); assert.equal(env.CONTROL_CENTER_MARKETS, 'EG'); assert.equal(env.JOBS_ENABLED, 'false'); }
  for (const args of [[], ['--tokens', 'per-role']]) {
    const wOld = fakeWorld(); await runMain(wOld, args);
    assert.equal(wOld.calls.spawnEnvs.length, 3);
    for (const env of wOld.calls.spawnEnvs) for (const k of Object.keys(REACH_ENV)) assert.ok(!(k in env), `${k} leaked into ${args.join(' ') || 'legacy'}`);
  }
});

test('CP-15 P3: default measurement is unchanged (no JIT port env injected, no report field) for every token profile even when the caller sets the flags', async () => {
  for (const args of [[], ['--tokens', 'per-role'], ['--tokens', 'per-role-reach']]) {
    const w = fakeWorld();
    const { code, report } = await runMain(w, args, { PATH: '/usr/bin', SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://caller.invalid' });
    assert.equal(code, 0, args.join(' '));
    assert.equal(w.calls.spawnEnvs.length, 3);
    for (const env of w.calls.spawnEnvs) {
      assert.equal('SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE' in env, false, 'default child env must not carry the P3 JIT flag');
      assert.equal('SEPARATION_PEER_SHARED_URL' in env, false, 'default child env must not carry the P3 shared URL');
    }
    assert.equal('jitGrantRemote' in report, false, 'default report schema unchanged');
  }
});

test('CP-15 P3: --jit-grant-remote opts in to the fixed non-secret remote JIT scratch env for every profile; caller env cannot change it and the report records the mode', async () => {
  for (const args of [['--jit-grant-remote'], ['--tokens', 'per-role', '--jit-grant-remote'], ['--tokens', 'per-role-reach', '--jit-grant-remote']]) {
    const w = fakeWorld();
    const { code, report } = await runMain(w, args, { PATH: '/usr/bin', SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE: 'false', SEPARATION_PEER_SHARED_URL: 'http://caller.invalid' });
    assert.equal(code, 0, args.join(' '));
    assert.equal(w.calls.spawnEnvs.length, 3);
    for (const env of w.calls.spawnEnvs) {
      assert.equal(env.SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE, 'true');
      assert.equal(env.SEPARATION_PEER_SHARED_URL, 'http://127.0.0.1:9');
      assert.ok(String(env.SEPARATION_PORT_SECRET).length >= 32);
      assert.equal('CONTROL_CENTER_ENABLED' in env, false);
    }
    assert.equal(report.jitGrantRemote.mode, 'P3-remote-unreachable-scratch-owner');
    assert.deepEqual(report.jitGrantRemote.env, { SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:9' });
  }
});

test('P12-32 N-05: only admin-passport-scale-supply gains ?markets=EG under per-role-reach; every other probe URL equals the probe-set path verbatim; old profiles gain no query', async () => {
  const probes = resolveProbes(manifest(), probeSet());
  const w = fakeWorld(); const { code } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0);
  const byPath = new Map(probes.map((p) => [p.path, p]));
  let sawSupplyOverride = 0;
  for (const raw of w.calls.urls) {
    const u = new URL(raw);
    if (u.pathname === '/api/v1/health/live') { assert.equal(u.search, ''); continue; }
    const p = byPath.get(u.pathname);
    assert.ok(p, `unexpected URL ${u.pathname}`);
    if (p.id === 'admin-passport-scale-supply') { assert.equal(u.search, `?markets=${REACH_MARKET}`); sawSupplyOverride++; }
    else assert.equal(u.search, '', `${p.id} gained a query under per-role-reach`);
  }
  assert.equal(sawSupplyOverride, 3 * 6, 'supply is fetched with the override on every rung attempt (new rung + 5 ladder rungs here)');
  const probeUrls = w.calls.urls.filter((u) => !u.endsWith('/api/v1/health/live'));
  assert.ok(probeUrls.length >= 3 * 66, 'at least one fetch per probe per run');
  assert.ok(w.calls.urls.filter((u) => u.includes('markets=')).every((u) => u.includes('/admin/passport-scale/supply/report?')));
  for (const args of [[], ['--tokens', 'per-role']]) {
    const wo = fakeWorld(); await runMain(wo, args);
    const si = wo.calls.urls.filter((u) => u.includes('supply/report'));
    assert.equal(si.length, 3 * (args[1] === 'per-role' ? 5 : 1), args.join(' '));
    assert.ok(si.every((u) => !u.includes('?') && u.endsWith('/api/v1/admin/passport-scale/supply/report')));
    assert.equal(effectiveProbePath(probes.find((p) => p.id === 'admin-passport-scale-supply'), args[1] ?? 'legacy'), '/api/v1/admin/passport-scale/supply/report');
  }
});

test('P12-32 N-06: per-role-reach tries the new structured-seat rung first for its target probes and records role/rungIds/attempts; a 5xx counts as reached', async () => {
  const statusFor = (path, c, search) => {
    if (path === P_PATHS.hub) return seatIs(c, 'ops_admin', 'marketplace') && c.acr ? 200 : 403;
    if (path === P_PATHS.supply) return seatIs(c, 'ops_admin', 'marketplace') && search === `?markets=${REACH_MARKET}` ? 500 : 403;
    if (path === P_PATHS.activity) return seatIs(c, 'kiorly_sales', 'business') ? 200 : 403;
    if (path === P_PATHS.cms) return seatIs(c, 'marketing', 'marketplace') ? 200 : 403;
    return 200; // non-target probes are not the subject of this test
  };
  const w = fakeWorld({ statusFor }); const { code, report } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0);
  const r1 = report.runs[0];
  const hub = traceOf(r1, 'admin-passport-v2-hub-contracts'); assert.deepEqual([hub.role, hub.attempts, hub.rungIds, hub.status], ['ops_admin@EG', [200], ['ops_admin@EG'], 200]);
  const sup = traceOf(r1, 'admin-passport-scale-supply'); assert.deepEqual([sup.role, sup.attempts, sup.rungIds, sup.status], ['ops_admin@EG', [500], ['ops_admin@EG'], 500]);
  const act = traceOf(r1, 'admin-growth-activity-policies'); assert.deepEqual([act.role, act.attempts, act.rungIds, act.status], ['kiorly_sales@business', [200], ['kiorly_sales@business'], 200]);
  const cms = traceOf(r1, 'admin-cms-dam-catalogue'); assert.deepEqual([cms.role, cms.attempts, cms.rungIds, cms.status], ['marketing@cms', [200], ['marketing@cms'], 200]);
  // a non-target ops probe walks only the unchanged ladder (first rung here); patient probes stay a single attempt
  const approvals = traceOf(r1, 'admin-approvals'); assert.deepEqual([approvals.role, approvals.attempts, approvals.rungIds], ['ops_admin', [200], ['ops_admin']]);
  const patient = traceOf(r1, 'me-profile'); assert.ok(!('role' in patient) && !('attempts' in patient) && !('rungIds' in patient));
  assert.deepEqual(report.reach, {
    targetProbeIds: P_TARGETS,
    targetsReached: [
      { id: 'admin-passport-v2-hub-contracts', status: 200, rung: 'ops_admin@EG' },
      { id: 'admin-passport-scale-supply', status: 500, rung: 'ops_admin@EG' },
      { id: 'admin-growth-activity-policies', status: 200, rung: 'kiorly_sales@business' },
      { id: 'admin-cms-dam-catalogue', status: 200, rung: 'marketing@cms' },
    ],
    targetsStill403: [], remaining403: [], allTargetsReached: true, everyRemaining403Explained: true,
  });
  assert.equal(report.summary.valid, true); assert.equal(report.summary.criterionClaim, 'NONE');
  // old per-role profile with the same fake world never mints the new seats and cannot pass the seat checks
  const pr = await runMain(fakeWorld({ statusFor }), ['--tokens', 'per-role']);
  assert.equal(traceOf(pr.report.runs[0], 'admin-cms-dam-catalogue').attempts.length, 5);
  assert.ok(!('reach' in pr.report));
});

test('P12-32 N-07: when a new rung is refused the walk falls back to the unchanged ladder, records every 403, stops at the first non-403 and never exceeds 6 attempts', async () => {
  const statusFor = (path, c) => {
    const roles = c?.kx_roles ?? [];
    if (path === P_PATHS.hub || path === P_PATHS.supply) return roles.includes('ops_admin') && !('kx_role_assignments' in c) ? 200 : 403; // refused on the structured seat, accepted on ladder rung 1
    if (path === P_PATHS.activity) return roles.includes('super_admin') ? 200 : 403; // last ladder rung
    if (path === P_PATHS.cms) return roles.includes('marketplace_super_admin') ? 200 : 403; // ladder rung 4
    return path.startsWith('/api/v1/admin') ? 403 : 200; // other admin ops probes never reachable
  };
  const w = fakeWorld({ statusFor }); const { code, report } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0);
  const r1 = report.runs[0];
  const hub = traceOf(r1, 'admin-passport-v2-hub-contracts'); assert.deepEqual([hub.role, hub.attempts], ['ops_admin', [403, 200]]); assert.deepEqual(hub.rungIds, ['ops_admin@EG', 'ops_admin']);
  const sup = traceOf(r1, 'admin-passport-scale-supply'); assert.deepEqual([sup.role, sup.attempts], ['ops_admin', [403, 200]]); assert.deepEqual(sup.rungIds, ['ops_admin@EG', 'ops_admin']);
  const act = traceOf(r1, 'admin-growth-activity-policies'); assert.deepEqual([act.role, act.attempts], ['super_admin', [403, 403, 403, 403, 403, 200]]); assert.deepEqual(act.rungIds, ['kiorly_sales@business', 'ops_admin', 'finance', 'support', 'marketplace_super_admin', 'super_admin']);
  const cms = traceOf(r1, 'admin-cms-dam-catalogue'); assert.deepEqual([cms.role, cms.attempts], ['marketplace_super_admin', [403, 403, 403, 403, 200]]); assert.deepEqual(cms.rungIds, ['marketing@cms', 'ops_admin', 'finance', 'support', 'marketplace_super_admin']);
  assert.ok(r1.probeTrace.filter((t) => t.auth === 'ops_admin').every((t) => t.attempts.length <= 6));
  const approvals = traceOf(r1, 'admin-approvals'); assert.deepEqual([approvals.role, approvals.attempts, approvals.rungIds], ['super_admin', [403, 403, 403, 403, 403], ['ops_admin', 'finance', 'support', 'marketplace_super_admin', 'super_admin']]);
  const reached = Object.fromEntries(report.reach.targetsReached.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(reached), P_TARGETS);
  assert.deepEqual(reached['admin-passport-v2-hub-contracts'], { id: 'admin-passport-v2-hub-contracts', status: 200, rung: 'ops_admin' });
  assert.deepEqual(reached['admin-passport-scale-supply'], { id: 'admin-passport-scale-supply', status: 200, rung: 'ops_admin' });
  assert.deepEqual(reached['admin-growth-activity-policies'], { id: 'admin-growth-activity-policies', status: 200, rung: 'super_admin' });
  assert.deepEqual(reached['admin-cms-dam-catalogue'], { id: 'admin-cms-dam-catalogue', status: 200, rung: 'marketplace_super_admin' });
  assert.equal(report.reach.allTargetsReached, true);
  // no token mixes a Business role with a marketplace family
  for (const c of w.calls.authHeaders.map(claimsOf)) { if ((c.kx_roles ?? []).includes('kiorly_sales')) assert.ok(!(c.kx_roles ?? []).some((r) => ['marketing', 'marketplace_super_admin', 'ops_admin'].includes(r))); }
  // 403s of the non-target admin ops probes are not one of the kept baseline classes -> not explained
  assert.ok(report.reach.remaining403.length > 0);
  assert.ok(report.reach.remaining403.every((x) => x.explained === false && /non-target/.test(x.explanation)));
  assert.equal(report.reach.everyRemaining403Explained, false);
});

test('P12-32 N-08: per-role-reach mints 9 distinct tokens per run (27 across runs), none leaks into the report or the printed lines, checks valid, no criterion claim', async () => {
  const w = fakeWorld(); const { code, report } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0);
  assert.equal(report.tokenProfile, REACH_PROFILE);
  assert.equal(report.summary.valid, true); assert.equal(report.summary.label, 'MEASURED-SCRATCH');
  assert.equal(report.summary.criterionClaim, 'NONE'); assert.equal(report.summary.scope, 'FLOOR, not a total');
  assert.ok(!JSON.stringify(report).includes('"met"'));
  const tokens = [...new Set(w.calls.authHeaders)];
  assert.equal(tokens.length, 27);
  const text = JSON.stringify(report) + w.calls.logs.join('\n');
  for (const t of tokens) { assert.ok(!text.includes(t), 'token leaked'); assert.ok(!text.includes(t.split('.')[2]), 'signature leaked'); }
  assert.deepEqual(report.runs.map((r) => r.tokenDigests.length), [9, 9, 9]);
  assert.equal(new Set(report.runs.flatMap((r) => r.tokenDigests)).size, 27);
  assert.equal(new Set(report.runs.map((r) => r.keyDigest)).size, 3);
});

test('P12-32 N-09: per-role-reach probeListDigest is computed from the effective requests; old profiles keep the raw digest; stable across runs; manifestDigest unchanged', async () => {
  const legacy = await runMain(fakeWorld());
  const pr = await runMain(fakeWorld(), ['--tokens', 'per-role']);
  const r1 = await runMain(fakeWorld(), ['--tokens', 'per-role-reach']);
  const r2 = await runMain(fakeWorld(), ['--tokens', 'per-role-reach']);
  assert.equal(legacy.report.probeListDigest, '08da4475fcd8', 'legacy raw probe-list digest is pinned');
  assert.equal(pr.report.probeListDigest, '08da4475fcd8', 'per-role raw probe-list digest is pinned');
  assert.equal(r1.report.probeListDigest, '4787b0071ed2', 'per-role-reach digest over effective requests is pinned');
  assert.equal(r2.report.probeListDigest, r1.report.probeListDigest);
  assert.notEqual(r1.report.probeListDigest, pr.report.probeListDigest);
  const probes = resolveProbes(manifest(), probeSet());
  assert.equal(digest12(probes.map((p) => `${p.method} ${effectiveProbePath(p, REACH_PROFILE)} ${p.auth}`).join('\n')), r1.report.probeListDigest);
  assert.equal(digest12(probes.map((p) => `${p.method} ${p.id === 'admin-passport-scale-supply' ? `${p.path}?markets=EG` : p.path} ${p.auth}`).join('\n')), r1.report.probeListDigest);
  assert.equal(r1.report.manifestDigest, legacy.report.manifestDigest);
  assert.equal(r1.report.manifestDigest, pr.report.manifestDigest);
});

test('P12-32 N-10a: a target 403 records only the stable denialCode (never the body/message), lists targetsStill403, explains it, and allTargetsReached is false', async () => {
  const secret = 'private-message-should-not-be-stored';
  const statusFor = (path) => (path === P_PATHS.cms ? 403 : 200);
  const bodyFor = (path, _c, status) => (status === 403 ? JSON.stringify({ code: 'FEATURE_DISABLED', message: secret, detail: { token: secret } }) : '{}');
  const w = fakeWorld({ statusFor, bodyFor }); const { code, report } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0);
  const cms = traceOf(report.runs[0], 'admin-cms-dam-catalogue');
  assert.equal(cms.status, 403); assert.equal(cms.denialCode, 'FEATURE_DISABLED');
  assert.equal(cms.role, 'super_admin'); assert.equal(cms.attempts.length, 6);
  assert.deepEqual(cms.rungIds, ['marketing@cms', 'ops_admin', 'finance', 'support', 'marketplace_super_admin', 'super_admin']);
  assert.ok(!JSON.stringify(report).includes(secret), 'no error message/body stored');
  assert.deepEqual(report.reach.targetsStill403, [{ id: 'admin-cms-dam-catalogue', denialCode: 'FEATURE_DISABLED', rung: 'super_admin' }]);
  assert.equal(report.reach.targetsReached.length, 3); assert.equal(report.reach.allTargetsReached, false);
  assert.equal(report.reach.remaining403.length, 1);
  const rem = report.reach.remaining403[0];
  assert.equal(rem.id, 'admin-cms-dam-catalogue'); assert.equal(rem.denialCode, 'FEATURE_DISABLED');
  assert.match(rem.explanation, /^FEATURE_DISABLED:/); assert.match(rem.explanation, /feature switch/);
  assert.equal(rem.explained, true);
  assert.equal(report.reach.everyRemaining403Explained, true);
});

test('P12-32 N-10b: a target 403 without a machine-readable code becomes UNEXPLAINED and everyRemaining403Explained is false', async () => {
  const w = fakeWorld({
    statusFor: (path) => (path === P_PATHS.cms ? 403 : 200),
    bodyFor: (path, _c, status) => (status === 403 ? JSON.stringify({ message: 'no code here' }) : '{}'),
  });
  const { code, report } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0);
  assert.equal(traceOf(report.runs[0], 'admin-cms-dam-catalogue').denialCode, 'UNEXPLAINED');
  assert.deepEqual(report.reach.targetsStill403, [{ id: 'admin-cms-dam-catalogue', denialCode: 'UNEXPLAINED', rung: 'super_admin' }]);
  assert.equal(report.reach.remaining403[0].denialCode, 'UNEXPLAINED'); assert.equal(report.reach.remaining403[0].explained, false);
  assert.match(report.reach.remaining403[0].explanation, /^UNEXPLAINED/);
  assert.equal(report.reach.everyRemaining403Explained, false);
  assert.ok(!JSON.stringify(report).includes('no code here'));
  assert.equal(denialCodeOf(403, 'not json'), 'UNEXPLAINED'); assert.equal(denialCodeOf(403, '{"code":123}'), 'UNEXPLAINED'); assert.equal(denialCodeOf(403, '{"code":"lower case"}'), 'UNEXPLAINED');
  assert.equal(denialCodeOf(403, '{"code":"MARKET_REQUIRED"}'), 'MARKET_REQUIRED'); assert.equal(denialCodeOf(200, '{"code":"X"}'), undefined);
  assert.match(explainDenial('UNEXPLAINED'), /^UNEXPLAINED/); assert.match(explainDenial(undefined), /^UNEXPLAINED/); assert.match(explainDenial('SOMETHING_NEW'), /SOMETHING_NEW: service denial gate/);
  // fail-closed: no traces at all means no target is reached
  const empty = summariseReach([{ probeTrace: [] }]);
  assert.equal(empty.allTargetsReached, false); assert.equal(empty.targetsReached.length, 0); assert.equal(empty.targetsStill403.length, 4);
});

test('P12-32 N-10c: every remaining 403 carries an explanation; kept none/patient baseline 403s are explained, a non-target ops 403 is not', async () => {
  const statusFor = (path) => (path === '/api/v1/support/policy' || path === '/api/v1/me/profile' ? 403 : 200); // one none probe and one patient probe stay 403 by their own route
  const w = fakeWorld({ statusFor }); const { code, report } = await runMain(w, ['--tokens', 'per-role-reach']);
  assert.equal(code, 0);
  assert.equal(report.reach.allTargetsReached, true);
  assert.deepEqual(report.reach.targetsStill403, []);
  const rem = Object.fromEntries(report.reach.remaining403.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(rem).sort(), ['me-profile', 'support-policy']);
  assert.equal(rem['support-policy'].auth, 'none'); assert.equal(rem['support-policy'].explanation, 'unauthenticated baseline (kept)'); assert.equal(rem['support-policy'].explained, true);
  assert.equal(rem['me-profile'].auth, 'patient'); assert.equal(rem['me-profile'].explanation, 'patient-bearer probe, outside the ops profile'); assert.equal(rem['me-profile'].explained, true);
  assert.equal(report.reach.everyRemaining403Explained, true);
  const w2 = fakeWorld({ statusFor: (path) => (path === '/api/v1/admin/approvals' ? 403 : 200) });
  const r2 = await runMain(w2, ['--tokens', 'per-role-reach']);
  assert.equal(r2.report.reach.allTargetsReached, true);
  const extra = r2.report.reach.remaining403.find((x) => x.id === 'admin-approvals');
  assert.ok(extra, 'a non-target ops probe refused on every rung is listed'); assert.equal(extra.auth, 'ops_admin'); assert.equal(extra.explained, false); assert.match(extra.explanation, /non-target ops_admin/);
  assert.equal(r2.report.reach.everyRemaining403Explained, false);
});

test('P12-32 N-11: per-role-reach report carries deterministic profile metadata (env, requestOverrides, rungPlan, rungs); old profiles carry none of it', async () => {
  const a = await runMain(fakeWorld(), ['--tokens', 'per-role-reach']);
  const b = await runMain(fakeWorld(), ['--tokens', 'per-role-reach']);
  const pa = a.report.profile; const pb = b.report.profile;
  assert.equal(a.report.tokenProfile, 'per-role-reach');
  assert.equal(pa.id, 'per-role-reach'); assert.equal(a.report.profileDigest, pa.digest); assert.equal(a.report.profileDigest, '5c435dfb80de');
  assert.equal(a.report.profileDigest, b.report.profileDigest, 'profile digest is independent of the per-run keys/tokens');
  assert.deepEqual(pa, pb);
  assert.deepEqual(pa.env, REACH_ENV);
  assert.deepEqual(pa.requestOverrides, { 'admin-passport-scale-supply': '?markets=EG' });
  assert.deepEqual(Object.keys(pa.requestOverrides), ['admin-passport-scale-supply']);
  const ladder = OPS_ROLE_LADDER.map((r) => r.role);
  assert.deepEqual(pa.rungPlan, reachRungPlan(resolveProbes(manifest(), probeSet())));
  assert.deepEqual(pa.rungPlan['admin-passport-v2-hub-contracts'], ['ops_admin@EG', ...ladder]);
  assert.deepEqual(pa.rungPlan['admin-passport-scale-supply'], ['ops_admin@EG', ...ladder]);
  assert.deepEqual(pa.rungPlan['admin-growth-activity-policies'], ['kiorly_sales@business', ...ladder]);
  assert.deepEqual(pa.rungPlan['admin-cms-dam-catalogue'], ['marketing@cms', ...ladder]);
  assert.deepEqual(pa.rungPlan['admin-approvals'], ladder);
  assert.deepEqual(pa.rungPlan['me-profile'], ['patient']);
  assert.equal(Object.keys(pa.rungPlan).length, 66);
  assert.deepEqual(pa.rungs, REACH_RUNGS.map((r) => ({ id: r.id, roles: r.roles, roleAssignments: r.roleAssignments })));
  assert.deepEqual(pa.rungs.map((r) => r.id), ['ops_admin@EG', 'kiorly_sales@business', 'marketing@cms']);
  const { digest, ...definition } = pa;
  assert.equal(a.report.profileDigest, digest12(canonicalJson(definition)));
  assert.equal(digest, digest12(canonicalJson(definition)));
  assert.equal(canonicalJson({ b: 1, a: [{ y: 2, x: 1 }] }), canonicalJson({ a: [{ x: 1, y: 2 }], b: 1 }));
  assert.equal(a.report.probeListDigest, '4787b0071ed2');
  for (const args of [[], ['--tokens', 'per-role']]) {
    const old = await runMain(fakeWorld(), args);
    assert.ok(!('profile' in old.report) && !('profileDigest' in old.report) && !('reach' in old.report), `old profile ${args.join(' ') || 'legacy'} carries new-profile metadata`);
  }
});
