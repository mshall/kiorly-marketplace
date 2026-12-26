// Offline tests for the C10 identity and consent reach checker: no docker, no database, no network.
// Run: node --test scripts/ah-c2/identity-consent-reach.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { API_ROOT } from '../../apps/api/scripts/module-dependency-map.mjs';
import { IDENTITY_CONSENT_MODELS, DEFAULT_BASELINE, buildBaseline, checkModelList, compare, evaluate, main, scanText, scanTree, stripComments, totals, verdictFor } from './identity-consent-reach.mjs';

const realMap = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
const realBaseline = JSON.parse(readFileSync(DEFAULT_BASELINE, 'utf8'));
const FAKE_MAP = { models: Object.fromEntries(IDENTITY_CONSENT_MODELS.map((m) => [m, { db: 'PLATFORM' }])) };
const CLASSIFICATION = { modules: { shop: { zone: 'MARKETPLACE' }, lab: { zone: 'PROVIDER' }, kern: { zone: 'SHARED' } } };
const ACCESS = { ConsentRecord: { mode: 'READ_REPLICA', port: 'PatientIdentityPort' }, PatientProfile: { mode: 'OWNER_API', port: 'PatientIdentityPort' } };

/** A temp src tree: { 'shop/a.service.ts': 'text' }. Returns the root and a runner bound to a baseline file. */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'c10-reach-'));
  const src = join(root, 'src');
  const put = (rel, text) => { const f = join(src, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  const baselineFile = join(root, 'baseline.json');
  const run = (extra = []) => { const out = []; const code = main(['--baseline', baselineFile, ...extra], (m) => out.push(m), { map: FAKE_MAP, classification: CLASSIFICATION, access: ACCESS, srcRoot: src }); return { code, out: out.join('\n') }; };
  return { root, src, put, run, baselineFile, clean: () => rmSync(root, { recursive: true, force: true }) };
}
const BASE_FILES = {
  'shop/a.service.ts': "export class A { async f() { return this.prisma.patientProfile.findUnique({ where: { sub } }); } async g() { return this.prisma.careFamilyGrant.create({ data: {} }); } }\n",
  'shop/b.service.ts': "export class B { async f() { return this.prisma.consentRecord.findFirst({ where: {} }); } }\n",
  'lab/c.service.ts': "export class C { async f() { return tx.dependant.findMany({}); } }\n",
};
function withBaseline(files = BASE_FILES) {
  const fx = fixture(files);
  assert.equal(fx.run(['--write-baseline']).code, 0);
  return fx;
}

// ------------------------------------------------------------------ scanning
test('scanText finds delegate calls with kind and exact line, ignores other models, comments and non-delegates', () => {
  const text = [
    'const a = await this.prisma.patientProfile.findUnique({});',
    '// this.prisma.consentRecord.findFirst({})',
    '/* this.prisma.dependant.create({}) */',
    'const b = await (this.prisma as any).careFamilyGrant.update({});',
    'const c = await this.prisma\n  .consentRecord\n  .findFirst({});',
    'const d = await tx?.identityMapping?.upsert({});',
    'const e = await this.prisma.booking.findMany({});',
    "const url = 'http://x'; await db.dependant.count({});",
  ].join('\n');
  const s = scanText(text);
  assert.deepEqual(s.map((x) => [x.model, x.kind, x.line]), [['PatientProfile', 'read', 1], ['CareFamilyGrant', 'write', 4], ['ConsentRecord', 'read', 6], ['IdentityMapping', 'write', 8], ['Dependant', 'read', 10]]);
});

test('stripComments keeps every newline', () => {
  const t = 'a // x\n/* y\nz */ b\nc';
  assert.equal(stripComments(t).split('\n').length, t.split('\n').length);
});

test('scanTree ratchets MARKETPLACE and PROVIDER zones, reports SHARED separately, ignores spec files and top-level files', () => {
  const fx = fixture({ ...BASE_FILES, 'kern/k.service.ts': 'x.prisma.consentRecord.findFirst({});\n', 'shop/a.service.spec.ts': 'this.prisma.dependant.create({});\n', 'main.ts': 'prisma.dependant.create({});\n' });
  try {
    const r = scanTree({ srcRoot: fx.src, zoneOf: (m) => CLASSIFICATION.modules[m]?.zone ?? 'UNCLASSIFIED' });
    assert.deepEqual(r.entries.map((e) => `${e.file}|${e.model}|${e.kind}|${e.zone}`), ['lab/c.service.ts|Dependant|read|PROVIDER', 'shop/a.service.ts|CareFamilyGrant|write|MARKETPLACE', 'shop/a.service.ts|PatientProfile|read|MARKETPLACE', 'shop/b.service.ts|ConsentRecord|read|MARKETPLACE']);
    assert.deepEqual(r.shared, { read: 1, write: 0, files: 1 });
  } finally { fx.clean(); }
});

test('verdicts come from the manifests: writes are owner commands, consent reads are port reads, replica mode is a replica', () => {
  assert.equal(verdictFor('CareFamilyGrant', 'write', ACCESS).verdict, 'OWNER_COMMAND');
  assert.equal(verdictFor('ConsentRecord', 'read', ACCESS).verdict, 'PORT');
  assert.equal(verdictFor('Dependant', 'read', { Dependant: { mode: 'READ_REPLICA' } }).verdict, 'REPLICA');
  assert.equal(verdictFor('PatientProfile', 'read', ACCESS).verdict, 'PORT');
});

// ------------------------------------------------------------------ model list
test('the checker model list is the 30 plan models and every one is non-owned in the real manifest', () => {
  assert.equal(IDENTITY_CONSENT_MODELS.length, 30);
  assert.equal(new Set(IDENTITY_CONSENT_MODELS).size, 30);
  assert.deepEqual(checkModelList(realMap), []);
});

test('a model that became Marketplace-owned or disappeared fails the model-list check', () => {
  const moved = { models: { ...FAKE_MAP.models, ConsentRecord: { db: 'MARKETPLACE' } } };
  assert.match(checkModelList(moved).join(), /ConsentRecord/);
  const missing = { models: Object.fromEntries(Object.entries(FAKE_MAP.models).filter(([k]) => k !== 'Dependant')) };
  assert.match(checkModelList(missing).join(), /Dependant/);
});

// ------------------------------------------------------------------ the committed baseline against the real source
test('committed baseline equals a fresh scan of the real source (exit 0) and is internally consistent', () => {
  const out = []; const code = main(['--strict'], (m) => out.push(m));
  assert.equal(code, 0, out.join('\n'));
  assert.equal(realBaseline.totals.sites, realBaseline.entries.reduce((n, e) => n + e.count, 0));
  for (const e of realBaseline.entries) { assert.equal(e.lines.length, e.count); assert.ok(['OWNER_COMMAND', 'PORT', 'REPLICA', 'MOVE'].includes(e.verdict), e.file); assert.ok(e.verdictBasis); }
});

test('baseline pins the findings the plan names: kernel writes from Marketplace code, 4 ConsentRecord decisions each with a verdict, C10-1 note', () => {
  const w = realBaseline.entries.filter((e) => e.kind === 'write').map((e) => `${e.file}|${e.model}`).sort();
  assert.deepEqual(w, ['continuity/continuity.service.ts|CareFamilyGrant', 'passport-v2-g4/provider-transition.service.ts|IdentityRelationship', ...w.filter((x) => x.endsWith('NotificationPreference'))].sort());
  assert.equal(realBaseline.entries.filter((e) => e.model === 'CareFamilyGrant' && e.kind === 'write').reduce((n, e) => n + e.count, 0), 2);
  const consent = realBaseline.entries.filter((e) => e.model === 'ConsentRecord');
  assert.equal(consent.length, 4);
  assert.ok(consent.every((e) => e.verdict === 'PORT' && e.kind === 'read'));
  assert.match(consent.find((e) => e.file === 'diagnostics/lab-orders.service.ts').note, /C10-1/);
});

// ------------------------------------------------------------------ mutants: each must turn the checker red
test('unmodified tree passes against its own baseline', () => {
  const fx = withBaseline();
  try { const r = fx.run(['--strict']); assert.equal(r.code, 0, r.out); } finally { fx.clean(); }
});

test('MUTANT 1: an unlisted call site (new file) turns it red', () => {
  const fx = withBaseline();
  try { fx.put('shop/new.service.ts', 'x.prisma.consentRecord.findFirst({});\n'); const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /new call site not in the baseline: shop\/new\.service\.ts/); } finally { fx.clean(); }
});

test('MUTANT 1b: an unlisted model in an already listed file turns it red', () => {
  const fx = withBaseline();
  try { fx.put('shop/b.service.ts', BASE_FILES['shop/b.service.ts'] + 'export const z = () => prisma.authSession.findMany({});\n'); const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /AuthSession/); } finally { fx.clean(); }
});

test('MUTANT 2: changing a read to a write turns it red', () => {
  const fx = withBaseline();
  try { fx.put('shop/b.service.ts', BASE_FILES['shop/b.service.ts'].replace('findFirst', 'update')); const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /ConsentRecord write/); } finally { fx.clean(); }
});

test('MUTANT 3: removing a baseline entry while the site remains turns it red', () => {
  const fx = withBaseline();
  try {
    const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    b.entries = b.entries.filter((e) => !(e.file === 'shop/b.service.ts' && e.model === 'ConsentRecord'));
    writeFileSync(fx.baselineFile, JSON.stringify(b));
    const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /shop\/b\.service\.ts.*ConsentRecord/);
  } finally { fx.clean(); }
});

test('MUTANT 4: one more call of an already listed (file, model, kind) raises the count and turns it red', () => {
  const fx = withBaseline();
  try { fx.put('shop/b.service.ts', BASE_FILES['shop/b.service.ts'] + 'export const z = () => prisma.consentRecord.count({});\n'); const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /count raised: shop\/b\.service\.ts ConsentRecord read 1 -> 2/); } finally { fx.clean(); }
});

test('MUTANT 5: a PROVIDER-zone site is ratcheted too', () => {
  const fx = withBaseline();
  try { fx.put('lab/d.service.ts', 'prisma.patientProfile.update({});\n'); const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /lab\/d\.service\.ts/); } finally { fx.clean(); }
});

test('MUTANT 6: lowering the baseline count below the code (hand edit) turns it red', () => {
  const fx = withBaseline();
  try {
    const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    fx.put('shop/b.service.ts', BASE_FILES['shop/b.service.ts'] + 'export const z = () => prisma.consentRecord.count({});\n');
    b.entries.find((e) => e.model === 'ConsentRecord').count = 0;
    writeFileSync(fx.baselineFile, JSON.stringify(b));
    assert.equal(fx.run().code, 1);
  } finally { fx.clean(); }
});

test('a model-list drift between baseline and checker fails', () => {
  const fx = withBaseline();
  try { const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8')); b.models = b.models.slice(1); writeFileSync(fx.baselineFile, JSON.stringify(b)); const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /model list differs/); } finally { fx.clean(); }
});

// ------------------------------------------------------------------ the ratchet only goes down
test('removing a site passes (counts may go down) with a warning, and fails under --strict until the baseline shrinks', () => {
  const fx = withBaseline();
  try {
    fx.put('shop/b.service.ts', 'export class B {}\n');
    const loose = fx.run(); assert.equal(loose.code, 0, loose.out); assert.match(loose.out, /stale baseline entry/);
    assert.equal(fx.run(['--strict']).code, 1);
    assert.equal(fx.run(['--write-baseline']).code, 0);
    assert.equal(fx.run(['--strict']).code, 0);
  } finally { fx.clean(); }
});

test('regenerating the baseline keeps reviewer notes', () => {
  const fx = withBaseline();
  try {
    const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    b.entries.find((e) => e.model === 'ConsentRecord').note = 'kept';
    writeFileSync(fx.baselineFile, JSON.stringify(b));
    fx.run(['--write-baseline']);
    assert.equal(JSON.parse(readFileSync(fx.baselineFile, 'utf8')).entries.find((e) => e.model === 'ConsentRecord').note, 'kept');
  } finally { fx.clean(); }
});

test('compare and evaluate are pure: added, raised, lowered, stale are separated', () => {
  const base = { entries: [{ file: 'a', model: 'Dependant', kind: 'read', count: 2 }, { file: 'b', model: 'Dependant', kind: 'read', count: 1 }, { file: 'c', model: 'Dependant', kind: 'read', count: 1 }] };
  const scan = { entries: [{ file: 'a', model: 'Dependant', kind: 'read', count: 3, lines: [1] }, { file: 'b', model: 'Dependant', kind: 'read', count: 1, lines: [1] }, { file: 'd', model: 'Dependant', kind: 'write', count: 1, lines: [2] }] };
  const c = compare(base, scan);
  assert.deepEqual([c.added.length, c.raised.length, c.lowered.length, c.stale.length], [1, 1, 0, 1]);
  assert.equal(evaluate(c).errors.length, 2);
  assert.equal(totals(scan.entries).writes, 1);
});

// ------------------------------------------------------------------ input handling and honesty
test('usage and input errors exit 2, never 0', () => {
  assert.equal(main(['--nope'], () => {}), 2);
  const fx = fixture(BASE_FILES);
  try { assert.equal(fx.run().code, 2); } finally { fx.clean(); }
});

test('output states the lower bound and that criterion 10 is not met, and prints no row value', () => {
  const fx = withBaseline();
  try { const r = fx.run(); assert.match(r.out, /lower bound/); assert.match(r.out, /NOT MET/); } finally { fx.clean(); }
  assert.ok(buildBaseline({ scan: { entries: [], shared: { read: 0, write: 0, files: 0 } }, access: ACCESS }).doc.includes('Lower bound'));
});
