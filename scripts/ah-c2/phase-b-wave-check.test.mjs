// node --test scripts/ah-c2/phase-b-wave-check.test.mjs
// Offline: reads the committed manifest and probe set; the "live reach" case needs npm ci + scripts/bootstrap.mjs and is skipped (not passed) without them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ROUTES, API_ROOT, ownerManifest, staticReach } from './boot-on-owned-only-db.mjs';
import { DEFAULT_MANIFEST, DEFAULT_PROBES, WAVE_IDS, evaluateFinal, evaluateWave, remainingAfter, unionMissingRelations, validateManifest, validateMeasuredRelations, validateProbeSet } from './phase-b-wave-check.mjs';
import { join } from 'node:path';

const load = (p) => JSON.parse(readFileSync(p, 'utf8'));
const clone = (o) => structuredClone(o);
const manifest = load(DEFAULT_MANIFEST);
const probes = load(DEFAULT_PROBES);
const reach = manifest.models.map((m) => m.model); // the 156 names (the live scan is compared in the last case)
const unmanagedTables = load(join(API_ROOT, 'boundaries', 'table-database-map.json')).unmanagedTables.tables; // the 11 raw-SQL EMPI tables (no Prisma model)
// Q-032: the Assistant* conversation cluster is MARKETPLACE-owned, so it is no longer a non-owned W6 model
const ASSISTANT_CLUSTER = ['AssistantConfirmation', 'AssistantCostDimDaily', 'AssistantEscalation', 'AssistantLink', 'AssistantSession', 'AssistantToolCall', 'AssistantTurn'];

test('manifest completeness: 156 models plus 11 unmanaged tables classified, wave sums 10/17/19/51/31/2/37', () => {
  const r = validateManifest(manifest, { reachModels: reach, unmanagedTables });
  assert.deepEqual(r.errors, []);
  assert.equal(manifest.models.length, 156);
  assert.equal(manifest.unmanaged.length, 11);
  assert.equal(manifest.expected.total, 167);
  // P12-27: three wave tags corrected (DeviceModel W1 to W3, IntegrationProfile W2 to W3, InboundEventInbox W1 to W6) and 11 unmanaged EMPI tables in W3
  assert.deepEqual(WAVE_IDS.map((w) => r.perWave[w]), [10, 17, 19, 51, 31, 2, 37]);
  const wave = (n) => manifest.models.find((m) => m.model === n).wave;
  assert.deepEqual(['DeviceModel', 'IntegrationProfile', 'InboundEventInbox'].map(wave), ['W3', 'W3', 'W6']);
});

test('Q-032: the 7 Assistant* cluster tables have no wave row and no W6 gate relation', () => {
  assert.deepEqual(manifest.models.filter((m) => ASSISTANT_CLUSTER.includes(m.model)).map((m) => m.model), []);
  assert.deepEqual(manifest.gates.perWave.W6.relations.filter((n) => ASSISTANT_CLUSTER.includes(n)), []);
  assert.ok(manifest.gates.perWave.W6.relations.includes('AiUsage')); // AiUsage stays PLATFORM (design D-1, route S3')
});

test('printed remaining equals 157, 140, 121, 70, 39, 37, 0 for W0 to W6', () => {
  const r = validateManifest(manifest, { reachModels: reach, unmanagedTables });
  assert.deepEqual(WAVE_IDS.map((w) => r.remaining[w]), [157, 140, 121, 70, 39, 37, 0]);
  assert.deepEqual(Object.values(remainingAfter({ W0: 1, W1: 2 }, 5)), [4, 2, 2, 2, 2, 2, 2]);
});

test('every row has an owner, a shape, a class and a status', () => {
  for (const r of manifest.models) {
    assert.ok(r.owner && r.owner.trim(), r.model);
    assert.match(r.shape, /^S[1-6]$/, r.model);
    assert.match(r.class, /^[A-G]$/, r.model);
    assert.ok(r.status, r.model);
  }
});

test('EmpiVerifierSource: an unmanaged raw-SQL table with no Prisma model is covered, and removing it turns the check red', () => {
  assert.ok(unmanagedTables.includes('EmpiVerifierSource'));
  assert.equal(manifest.models.some((m) => m.model === 'EmpiVerifierSource'), false); // no Prisma model is invented
  assert.deepEqual(validateManifest(manifest, { reachModels: reach, unmanagedTables }).errors, []);
  const c = clone(manifest); c.unmanaged = c.unmanaged.filter((u) => u.table !== 'EmpiVerifierSource');
  const r = validateManifest(c, { reachModels: reach, unmanagedTables });
  assert.ok(r.errors.some((e) => e.startsWith('EmpiVerifierSource: unmanaged raw-SQL table')));
  assert.ok(r.errors.some((e) => e.startsWith('total:')));
  assert.ok(validateMeasuredRelations(c, ['EmpiVerifierSource']).some((e) => e.startsWith('EmpiVerifierSource: measured missing relation with no wave entry')));
  const x = clone(manifest); x.unmanaged.push({ ...x.unmanaged[0], table: 'EmpiInvented' });
  assert.ok(validateManifest(x, { reachModels: reach, unmanagedTables }).errors.some((e) => e.startsWith('EmpiInvented: classified as unmanaged but not')));
  const d = clone(manifest); d.unmanaged.push({ ...d.unmanaged[0] });
  assert.ok(validateManifest(d, { reachModels: reach, unmanagedTables }).errors.some((e) => e.includes('classified twice')));
});

test('per-role union: the 14 added relations are all classified; an unknown measured relation fails as unclassified; the 11 EMPI tables sit in the W3 gate', () => {
  assert.equal(manifest.measuredPerRole.added.length, 14);
  assert.deepEqual(validateMeasuredRelations(manifest, manifest.measuredPerRole.added), []);
  assert.deepEqual(validateMeasuredRelations(manifest, ['SeededUnknownRelation']), ['SeededUnknownRelation: measured missing relation with no wave entry (unclassified)']);
  const w3 = new Set(manifest.gates.perWave.W3.relations);
  for (const t of unmanagedTables) assert.ok(w3.has(t), t);
  // every gate relation list agrees with the row waves, so a measured relation is gated by the wave that owns it
  for (const w of WAVE_IDS) for (const n of manifest.gates.perWave[w].relations) {
    const row = manifest.models.find((m) => m.model === n) ?? manifest.unmanaged.find((u) => u.table === n);
    assert.equal(row?.wave, w, `${n} gated in ${w}`);
  }
});

test('a seeded extra reached model turns the check red (unclassified)', () => {
  const r = validateManifest(manifest, { reachModels: [...reach, 'SeededExtraModel'] });
  assert.ok(r.errors.some((e) => e.startsWith('SeededExtraModel: reached by Marketplace code but not classified')));
});

test('a model classified twice turns the check red, in the same wave and across waves', () => {
  const a = clone(manifest); a.models.push({ ...a.models[0] });
  assert.ok(validateManifest(a, { reachModels: reach }).errors.some((e) => e.includes('classified twice')));
  const b = clone(manifest); b.models.push({ ...b.models[0], wave: 'W6' });
  const rb = validateManifest(b, { reachModels: reach });
  assert.ok(rb.errors.some((e) => e.includes('classified twice')));
  assert.ok(rb.errors.some((e) => e.startsWith('total:')));
});

test('a removed row turns the check red (unclassified) and moves the wave count', () => {
  const c = clone(manifest); const gone = c.models.splice(7, 1)[0];
  const r = validateManifest(c, { reachModels: reach });
  assert.ok(r.errors.some((e) => e.startsWith(`${gone.model}: reached`)));
  assert.ok(r.errors.some((e) => e.startsWith('total:')));
});

test('a model that moves wave breaks the plan counts', () => {
  const c = clone(manifest); c.models[0].wave = c.models[0].wave === 'W0' ? 'W1' : 'W0';
  const r = validateManifest(c, { reachModels: reach });
  assert.ok(r.errors.some((e) => /^W\d: \d+ models, plan says/.test(e)));
});

test('missing owner, bad shape, bad wave and bad class are each reported', () => {
  const c = clone(manifest);
  c.models[1].owner = ''; c.models[2].shape = 'S9'; c.models[3].wave = 'W7'; c.models[4].class = 'Z';
  const e = validateManifest(c, { reachModels: reach }).errors.join('\n');
  assert.match(e, /owner missing/); assert.match(e, /not S1 to S6/); assert.match(e, /is not one of W0/); assert.match(e, /is not A to G/);
});

test('a classified model unknown to the owner map is an error; one no longer reached is only a warning', () => {
  const nonOwned = Object.fromEntries(reach.map((m) => [m, 'PLATFORM']));
  const a = validateManifest(manifest, { reachModels: reach, nonOwned });
  assert.deepEqual(a.errors, []);
  delete nonOwned[reach[0]];
  assert.ok(validateManifest(manifest, { reachModels: reach, nonOwned }).errors.some((e) => e.includes('not a non-owned model')));
  const w = validateManifest(manifest, { reachModels: reach.slice(1), nonOwned: Object.fromEntries(reach.map((m) => [m, 'PLATFORM'])) });
  assert.deepEqual(w.errors, []);
  assert.equal(w.warnings.length, 1);
});

test('the probe set has at least 40 probes, the 19 T-A8 routes unchanged, at least 21 added authenticated probes on 21 modules', () => {
  const r = validateProbeSet(probes, { manifest });
  assert.deepEqual(r.errors, []);
  assert.ok(r.total >= 40); assert.ok(r.addedAuthenticated >= 21);
  assert.deepEqual(probes.probes.filter((p) => p.kind === 'existing').map((p) => p.path), ROUTES);
});

test('probe set rules: size, ids, credentials, extra fields, route drift, wave minimums', () => {
  const small = clone(probes); small.probes = small.probes.slice(0, 39);
  assert.ok(validateProbeSet(small, { manifest }).errors.some((e) => e.includes('needs at least 40')));
  const dup = clone(probes); dup.probes[30].id = dup.probes[29].id;
  assert.ok(validateProbeSet(dup, { manifest }).errors.some((e) => e.includes('duplicate id')));
  const cred = clone(probes); cred.probes[25].token = 'x';
  assert.ok(validateProbeSet(cred, { manifest }).errors.some((e) => e.includes('is not allowed')));
  const jwt = clone(probes); jwt.note = 'Bearer abcdefghijklmnop';
  assert.ok(validateProbeSet(jwt, { manifest }).errors.some((e) => e.includes('credential')));
  const drift = clone(probes); drift.probes[0].path = '/api/v1/health/other';
  assert.ok(validateProbeSet(drift, { manifest }).errors.some((e) => e.includes('must equal the 19 routes')));
  const noauth = clone(probes); for (const p of noauth.probes) if (p.kind === 'added') p.auth = 'none';
  assert.ok(validateProbeSet(noauth, { manifest }).errors.some((e) => e.includes('added authenticated probes')));
  const w1 = clone(probes); for (const p of w1.probes) if (p.wave === 'W1') delete p.wave;
  assert.ok(validateProbeSet(w1, { manifest }).errors.some((e) => e.startsWith('W1:')));
  const gone = clone(probes); gone.probes = gone.probes.filter((p) => p.id !== 'bootstrap');
  assert.ok(validateProbeSet(gone, { manifest }).errors.some((e) => e.includes('"bootstrap" is not in the probe set')));
});

test('union over 3 runs: one run proves nothing, two runs are refused', () => {
  const u = unionMissingRelations([{ missingRelations: ['A'] }, { missingRelations: ['B', 'A'] }, { missingRelations: [] }]);
  assert.deepEqual(u.union, ['A', 'B']); assert.deepEqual(u.errors, []);
  assert.equal(unionMissingRelations([{ missingRelations: [] }, { missingRelations: [] }]).errors.length, 1);
  assert.equal(unionMissingRelations(undefined).errors.length, 1);
});

const w0Measures = { flagParityDifferences: 0, writesToW0TablesFromMarketplace: 0, marketStateMatrixEqualPercent: 100 };
const w0Probes = [{ id: 'markets', status: 200 }, { id: 'bootstrap', status: 200 }, { id: 'flags-effective', status: 200 }];
const clean = () => [{ missingRelations: [] }, { missingRelations: [] }, { missingRelations: [] }];

test('W0 gate: 0 of 6 relations missing in the union, 0 of 3 probes 5xx, parity 0, writes 0', () => {
  assert.equal(evaluateWave(manifest, 'W0', { runs: clean(), probes: w0Probes, measures: w0Measures }).met, true);
  // today (T-A8, MEASURED-SCRATCH): 5 of 5 missing, 3 of 3 answer 500
  const today = evaluateWave(manifest, 'W0', { runs: [{ missingRelations: ['FlagDefinition', 'FlagValue'] }, { missingRelations: ['ControlState', 'FlagGateEvidence', 'OrganisationAttribute'] }, { missingRelations: [] }], probes: w0Probes.map((p) => ({ ...p, status: 500 })), measures: w0Measures });
  assert.equal(today.met, false);
  assert.equal(today.checks.find((c) => c.key.includes('relations missing')).value, 5);
  assert.equal(today.checks.find((c) => c.key.includes('5xx')).value, 3);
});

test('a missing relation seen in only one of three runs still fails the gate (union)', () => {
  const r = evaluateWave(manifest, 'W0', { runs: [{ missingRelations: [] }, { missingRelations: ['FlagValue'] }, { missingRelations: [] }], probes: w0Probes, measures: w0Measures });
  assert.equal(r.met, false);
});

test('a relation of another wave does not fail W0; a measurement that is absent fails as UNVERIFIED', () => {
  assert.equal(evaluateWave(manifest, 'W0', { runs: [{ missingRelations: ['Communication'] }, ...clean().slice(1)], probes: w0Probes, measures: w0Measures }).met, true);
  const noMeasure = evaluateWave(manifest, 'W0', { runs: clean(), probes: w0Probes, measures: { flagParityDifferences: 0 } });
  assert.equal(noMeasure.met, false);
  assert.ok(noMeasure.checks.some((c) => c.reason === 'UNVERIFIED (not measured)'));
  assert.equal(evaluateWave(manifest, 'W0', { runs: clean(), probes: w0Probes.slice(0, 2), measures: w0Measures }).met, false);
});

test('every wave has a gate; W5 needs N >= 1000 injected writes; W1 and W2 need 6 tagged probes', () => {
  for (const w of WAVE_IDS) assert.ok(manifest.gates.perWave[w], w);
  const w5 = { injectedWrites: 999, auditEventsLost: 0, writesCommittedWithoutAuditEvent: 0, chainBreaksAfterReplay: 0, perAggregateOrderViolations: 0 };
  assert.equal(evaluateWave(manifest, 'W5', { runs: clean(), measures: w5 }).met, false);
  assert.equal(evaluateWave(manifest, 'W5', { runs: clean(), measures: { ...w5, injectedWrites: 1000 } }).met, true);
  for (const w of ['W1', 'W2']) assert.equal(manifest.gates.perWave[w].probes5xx.minProbes, 6);
  const w1ids = probes.probes.filter((p) => p.wave === 'W1').map((p) => ({ id: p.id, wave: p.wave, status: 200 }));
  const g1 = evaluateWave(manifest, 'W1', { runs: clean(), probes: w1ids, measures: { communicationRowsForSameKeyTwice: 1, rowsAddedToW1TablesOnMarketplaceDb: 0, consentSuppressionParityDifferences: 0 } });
  assert.equal(g1.met, true, JSON.stringify(g1.checks.filter((c) => !c.ok)));
});

test('final gate: union 0, probed 5xx 0 of N >= 40 authenticated, static remaining 0', () => {
  const ok = probes.probes.map((p) => ({ id: p.id, auth: p.auth, status: 200 }));
  assert.equal(evaluateFinal(manifest, { runs: clean(), probes: ok }, { staticRemaining: 0 }).met, true);
  assert.equal(evaluateFinal(manifest, { runs: clean(), probes: ok }, { staticRemaining: 167 }).met, false);
  assert.equal(evaluateFinal(manifest, { runs: clean(), probes: ok.map((p, i) => (i === 3 ? { ...p, status: 500 } : p)) }, { staticRemaining: 0 }).met, false);
  assert.equal(evaluateFinal(manifest, { runs: clean(), probes: ok.slice(0, 50) }, { staticRemaining: 0 }).met, false); // fewer than 40 authenticated
});

test('live static reach equals the manifest (needs npm ci + bootstrap; skipped otherwise)', async (t) => {
  const map = load(join(API_ROOT, 'boundaries', 'table-database-map.json'));
  const nonOwned = ownerManifest(map).nonOwned;
  const r = await staticReach(nonOwned);
  if (r.label !== 'CODE-READ') { t.skip(`static reach unavailable: ${r.error}`); return; }
  const v = validateManifest(manifest, { reachModels: r.models.map((m) => m.model), nonOwned, unmanagedTables });
  assert.deepEqual(v.errors, []);
  // Known warnings: models the manifest classifies on purpose although the delegate-call scan cannot see them
  // (alias or value-passing use, W782 V3). Any other warning still fails; remove an entry when the scan sees the model.
  const KNOWN_UNSEEN = []; // empty today; RefundDestinationChoice is MARKETPLACE-owned (W800) and stays outside the manifest
  const unexpected = v.warnings.filter((w) => !KNOWN_UNSEEN.some((m) => w.startsWith(`${m}:`)));
  assert.deepEqual(unexpected, []);
});
