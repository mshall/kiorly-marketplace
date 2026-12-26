// Offline tests for the three-run authenticated driver: no docker, no database, no network beyond nothing (every outside dependency is faked).
// Run: node --test scripts/ah-c2/three-runs-authenticated.test.mjs
// Mutation set (each one turns a test red): M1 probe list truncated to 19, M2 a run skipped, M3 a token reused across runs, M4 key pair reused, M5 digest not updated,
// M6 pg log not read, M7 settle below 45 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, createVerify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_ROOT, ownerManifest } from './boot-on-owned-only-db.mjs';
import { DEFAULT_MANIFEST, OPS_ROLE_LADDER, assertLocalIssuer, bucketProbes, digest12, main, mintSyntheticToken, newRunKeys, relationsInWindow, resolveProbes, startJwksServer, summarise, summariseProbeTrace, validateManifest } from './three-runs-authenticated.mjs';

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

function fakeWorld({ perRunMissing = [['PolicySetting'], ['PolicySetting', 'FlagValue'], ['PolicySetting', 'MessageLog', 'FlagValue']], pgLogThrows = false, prerequisites = true, emitByPath = null, statusFor = null } = {}) {
  const calls = { sleeps: [], authHeaders: [], rmed: [], spawned: 0, paths: [], jwks: 0, sh: [] }; let child;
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
    spawn: () => { calls.spawned++; const c = new EventEmitter(); child = c; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.exitCode = null; c.kill = () => {}; return c; },
    fetch: async (url, init = {}) => {
      const path = new URL(url).pathname; calls.paths.push(path);
      const auth = init.headers?.authorization; if (auth) calls.authHeaders.push(auth.slice(7));
      const idx = calls.spawned - 1;
      if (emitByPath?.[path]) child.stdout.emit('data', emitByPath[path].map((r) => `The table \`public.${r}\` does not exist in the current database.\n`).join(''));
      const body = !emitByPath && path === '/api/v1/markets' ? perRunMissing[idx].map((r) => `The table \`public.${r}\` does not exist in the current database.`).join('\n') : '{}';
      const claims = auth ? JSON.parse(Buffer.from(auth.slice(7).split('.')[1], 'base64url')) : null;
      return { status: statusFor ? statusFor(path, claims) : path.startsWith('/api/v1/admin') ? 403 : 200, text: async () => body };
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

async function runMain(world, extra = []) {
  const out = join(mkdtempSync(join(tmpdir(), 'w718-')), 'r.json');
  const code = await main(['--out', out, '--in-run-settle-ms', '0', ...extra], { PATH: '/usr/bin' }, world.deps);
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
