// Offline tests for the C10 identity and consent reach checker: no docker, no database, no network.
// Run: node --test scripts/ah-c2/identity-consent-reach.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { API_ROOT } from '../../apps/api/scripts/module-dependency-map.mjs';
import { IDENTITY_CONSENT_MODELS, DEFAULT_BASELINE, buildBaseline, checkModelList, compare, evaluate, main, scanIndirectText, scanRawSqlText, scanText, scanTree, scanTooling, stripComments, totals, verdictFor } from './identity-consent-reach.mjs';

const realMap = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
const realBaseline = JSON.parse(readFileSync(DEFAULT_BASELINE, 'utf8'));
const FAKE_MAP = { models: Object.fromEntries(IDENTITY_CONSENT_MODELS.map((m) => [m, { db: 'PLATFORM' }])) };
const CLASSIFICATION = { modules: { shop: { zone: 'MARKETPLACE' }, lab: { zone: 'PROVIDER' }, kern: { zone: 'SHARED' } } };
const ACCESS = { ConsentRecord: { mode: 'READ_REPLICA', port: 'PatientIdentityPort' }, PatientProfile: { mode: 'OWNER_API', port: 'PatientIdentityPort' } };

/** A temp src tree: { 'shop/a.service.ts': 'text' }, optionally with a temp prisma tooling tree. Returns the roots and a baseline runner. */
function fixture(files, { tooling } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'c10-reach-'));
  const src = join(root, 'src');
  const put = (rel, text) => { const f = join(src, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  let toolingRoot;
  if (tooling) {
    toolingRoot = join(root, 'prisma');
    for (const [rel, text] of Object.entries(tooling)) { const f = join(toolingRoot, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
  }
  const baselineFile = join(root, 'baseline.json');
  const run = (extra = []) => { const out = []; const code = main(['--baseline', baselineFile, ...extra], (m) => out.push(m), { map: FAKE_MAP, classification: CLASSIFICATION, access: ACCESS, srcRoot: src, ...(toolingRoot ? { toolingRoot } : {}) }); return { code, out: out.join('\n') }; };
  return { root, src, toolingRoot, put, run, baselineFile, clean: () => rmSync(root, { recursive: true, force: true }) };
}
const BASE_FILES = {
  'shop/a.service.ts': "export class A { async f() { return this.prisma.patientProfile.findUnique({ where: { sub } }); } async g() { return this.prisma.careFamilyGrant.create({ data: {} }); } }\n",
  'shop/b.service.ts': "export class B { async f() { return this.prisma.consentRecord.findFirst({ where: {} }); } }\n",
  'lab/c.service.ts': "export class C { async f() { return tx.dependant.findMany({}); } }\n",
};
function withBaseline(files = BASE_FILES, opts = {}) {
  const fx = fixture(files, opts);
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

test('baseline pins the findings the plan names: kernel writes and all 4 ConsentRecord read sites removed via owner ports (Q-308 S3a, Q-309 S3b, Q-534 S3d combined)', () => {
  const w = realBaseline.entries.filter((e) => e.kind === 'write').map((e) => `${e.file}|${e.model}`).sort();
  // Q-308 C10 S3a: the 3 OWNER_COMMAND writes (CareFamilyGrant grant and revoke, NotificationPreference opt-out) are owner command calls; no kernel delegate write is left in zone code
  assert.deepEqual(w, []);
  assert.equal(realBaseline.entries.filter((e) => e.model === 'IdentityRelationship' && e.kind === 'write').length, 0, 'P12-13b converted the IdentityRelationship write: it is no longer a Marketplace delegate site');
  assert.equal(realBaseline.entries.filter((e) => e.model === 'CareFamilyGrant' && e.kind === 'write').reduce((n, e) => n + e.count, 0), 0);
  const consent = realBaseline.entries.filter((e) => e.model === 'ConsentRecord');
  assert.deepEqual(consent, []);
  for (const file of ['diagnostics/lab-orders.service.ts', 'growth/attribution/attribution.service.ts', 'growth/attribution-models/model-data.service.ts', 'growth/automation/automation-triggers.service.ts']) {
    assert.deepEqual(realBaseline.entries.filter((e) => e.file === file && e.model === 'ConsentRecord'), [], `${file} ConsentRecord read removed via effectiveConsent port`);
  }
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

// ------------------------------------------------------------------ indirect full-row reads: PatientService.profileBySub callers (P12-11e / W949 caveat 5)
test('scanIndirectText finds profileBySub calls (member, optional, generic, bare) with exact line, ignores comments and declarations', () => {
  const text = [
    'const a = await this.patients.profileBySub(sub);',
    '// const a = await this.patients.profileBySub(sub);',
    '/* this.patients.profileBySub(sub) */',
    'const b = await this.patients?.profileBySub?.(sub);',
    'const c = await (this.patients as any).profileBySub<string>(sub);',
    'const d = profileBySub(sub);',
    'const e = this.patients.profileOther(sub);',
    'const f = this.patients.profileBySub;',
    'class Fake { async profileBySub(sub: string): Promise<void> { await this.x(sub); } }',
    'function profileBySub(sub: string) { return sub; }',
  ].join('\n');
  const s = scanIndirectText(text);
  assert.deepEqual(s.map((x) => [x.model, x.kind, x.via, x.line]), [
    ['PatientProfile', 'read', 'profileBySub', 1], ['PatientProfile', 'read', 'profileBySub', 4], ['PatientProfile', 'read', 'profileBySub', 5], ['PatientProfile', 'read', 'profileBySub', 6],
  ]);
});

test('scanTree ratchets profileBySub as an indirect PatientProfile read in MARKETPLACE/PROVIDER zones and reports SHARED only', () => {
  const fx = fixture({
    ...BASE_FILES,
    'shop/c.service.ts': 'export class C { async f(sub: string) { return this.patients.profileBySub(sub); } }\n',
    'lab/d.service.ts': 'export const d = (patients: any, sub: string) => patients.profileBySub(sub);\n',
    'kern/k.service.ts': 'export const k = (patients: any, sub: string) => patients.profileBySub(sub);\n',
    'shop/c.service.spec.ts': 'x.profileBySub(sub);\n',
  });
  try {
    const r = scanTree({ srcRoot: fx.src, zoneOf: (m) => CLASSIFICATION.modules[m]?.zone ?? 'UNCLASSIFIED' });
    assert.deepEqual(r.indirect.map((e) => `${e.file}|${e.model}|${e.kind}|${e.via}|${e.zone}|${e.count}|${e.lines}`), [
      'lab/d.service.ts|PatientProfile|read|profileBySub|PROVIDER|1|1',
      'shop/c.service.ts|PatientProfile|read|profileBySub|MARKETPLACE|1|1',
    ]);
    assert.deepEqual(r.shared, { read: 0, write: 0, files: 0 });
    assert.deepEqual(r.sharedIndirect, { sites: 1, files: 1 });
    assert.equal(r.entries.some((e) => e.via === 'profileBySub'), false, 'indirect reads stay out of the delegate entries');
    assert.ok(r.entries.every((e) => e.file !== 'shop/c.service.spec.ts'), 'spec files are not scanned');
  } finally { fx.clean(); }
});

// ------------------------------------------------------------------ raw SQL text naming the PatientProfile table
test('scanRawSqlText classifies FROM/JOIN reads and INSERT/UPDATE/DELETE/TRUNCATE/DDL writes at the exact table line, ignoring comments, other tables and prose', () => {
  const text = [
    'const q1 = Prisma.sql`SELECT p.sub FROM "PatientProfile" p JOIN "Booking" b ON b."sub" = p.sub`;',
    'const q2 = prisma.$executeRawUnsafe(`DELETE FROM "PatientProfile" WHERE sub = $1`, sub);',
    'const q3 = Prisma.sql`UPDATE public."PatientProfile" SET market = ${m} WHERE sub = ${sub}`;',
    'const q4 = Prisma.sql`INSERT INTO "PatientProfile" ("id", "sub") VALUES (${id}, ${sub})`;',
    'const q5 = Prisma.sql`TRUNCATE TABLE "PatientProfile"`;',
    '// const q6 = Prisma.sql`DELETE FROM "PatientProfile"`;',
    '/* const q7 = Prisma.sql`UPDATE "PatientProfile" SET x = 1`; */',
    'const q8 = Prisma.sql`SELECT * FROM "PatientProfileReads"`;',
    'const q9 = Prisma.sql`SELECT * FROM "Booking"`;',
    'const q10 = "PatientProfile rows loaded";',
    'const q11 = Prisma.sql`SELECT b.id FROM "Booking" b LEFT JOIN "patient_profile" p ON p.sub = b.sub`;',
    'const q12 = Prisma.sql`',
    '  SELECT p.sub',
    '  FROM',
    '    "PatientProfile" p',
    '`;',
    'const q13 = Prisma.sql`ALTER TABLE "PatientProfile" ADD COLUMN x text`;',
    'const q14 = Prisma.sql`INSERT INTO "Booking" ("id") SELECT "id" FROM "patientProfile"`;',
    'const q15 = Prisma.sql`DELETE FROM "Booking" WHERE "sub" IN (SELECT "sub" FROM "PatientProfile")`;',
  ].join('\n');
  const s = scanRawSqlText(text);
  assert.deepEqual(s.map((x) => [x.model, x.kind, x.via, x.line]), [
    ['PatientProfile', 'read', 'rawSql', 1],
    ['PatientProfile', 'write', 'rawSql', 2],
    ['PatientProfile', 'write', 'rawSql', 3],
    ['PatientProfile', 'write', 'rawSql', 4],
    ['PatientProfile', 'write', 'rawSql', 5],
    ['PatientProfile', 'read', 'rawSql', 11],
    ['PatientProfile', 'read', 'rawSql', 15],
    ['PatientProfile', 'write', 'rawSql', 17],
    ['PatientProfile', 'read', 'rawSql', 18],
    ['PatientProfile', 'read', 'rawSql', 19],
  ]);
});

test('scanTree ratchets raw SQL naming PatientProfile in zone code and reports SHARED only; scanTooling covers prisma tooling raw SQL as TOOLING', () => {
  const fx = fixture({
    ...BASE_FILES,
    'shop/c.service.ts': 'export const wipe = (prisma: any) => prisma.$executeRawUnsafe(`DELETE FROM "PatientProfile" WHERE sub = $1`, "x");\n',
    'lab/d.service.ts': 'export const read = (tx: any) => tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n',
    'kern/k.service.ts': 'export const k = (tx: any) => tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n',
  }, { tooling: { 'demo/seed.ts': 'await prisma.$executeRawUnsafe(`DELETE FROM "PatientProfile" WHERE sub = $1`, sub);\n', 'generated/client.ts': 'prisma.$executeRawUnsafe(`DELETE FROM "PatientProfile"`);\n' } });
  try {
    const r = scanTree({ srcRoot: fx.src, zoneOf: (m) => CLASSIFICATION.modules[m]?.zone ?? 'UNCLASSIFIED' });
    assert.deepEqual(r.rawSql.map((e) => `${e.file}|${e.model}|${e.kind}|${e.via}|${e.zone}|${e.count}`), [
      'lab/d.service.ts|PatientProfile|read|rawSql|PROVIDER|1',
      'shop/c.service.ts|PatientProfile|write|rawSql|MARKETPLACE|1',
    ]);
    assert.deepEqual(r.shared, { read: 0, write: 0, files: 0 });
    assert.deepEqual(r.sharedRawSql, { sites: 1, files: 1 });
    const t = scanTooling({ root: fx.toolingRoot });
    assert.deepEqual(t.map((e) => `${e.file}|${e.module}|${e.zone}|${e.model}|${e.kind}|${e.via}|${e.count}|${e.lines}`), [
      'prisma/demo/seed.ts|prisma|TOOLING|PatientProfile|write|rawSql|1|1',
    ]);
  } finally { fx.clean(); }
});

// ------------------------------------------------------------------ ratchet: indirect and rawSql classes turn red on new sites
test('MUTANT 7: a new profileBySub caller turns the checker red; the error names the indirect class', () => {
  const fx = withBaseline();
  try {
    fx.put('shop/new.service.ts', 'export const f = (patients: any, sub: string) => patients.profileBySub(sub);\n');
    const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /new call site not in the baseline \[profileBySub\]: shop\/new\.service\.ts:1 PatientProfile read/);
  } finally { fx.clean(); }
});

test('MUTANT 8: one more profileBySub call in a listed file raises the indirect count and turns it red', () => {
  const fx = withBaseline({ ...BASE_FILES, 'shop/c.service.ts': 'export const f = (p: any, sub: string) => p.profileBySub(sub);\n' });
  try {
    fx.put('shop/c.service.ts', 'export const f = (p: any, sub: string) => p.profileBySub(sub);\nexport const g = (p: any, sub: string) => p.profileBySub(sub);\n');
    const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /count raised \[profileBySub\]: shop\/c\.service\.ts PatientProfile read 1 -> 2/);
  } finally { fx.clean(); }
});

test('MUTANT 9: a new raw SQL read of PatientProfile turns the checker red', () => {
  const fx = withBaseline({ ...BASE_FILES, 'shop/c.service.ts': 'export const q = (tx: any) => tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n' });
  try {
    fx.put('shop/d.service.ts', 'export const q = (tx: any) => tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n');
    const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /new call site not in the baseline \[rawSql\]: shop\/d\.service\.ts:1 PatientProfile read/);
  } finally { fx.clean(); }
});

test('MUTANT 10: changing a raw SQL read to a write is a new write site and leaves the read stale', () => {
  const fx = withBaseline({ ...BASE_FILES, 'shop/c.service.ts': 'export const q = (tx: any) => tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n' });
  try {
    fx.put('shop/c.service.ts', 'export const q = (tx: any) => tx.$executeRawUnsafe(`DELETE FROM "PatientProfile" WHERE sub = $1`, "x");\n');
    const r = fx.run(); assert.equal(r.code, 1);
    assert.match(r.out, /new call site not in the baseline \[rawSql\]: shop\/c\.service\.ts:1 PatientProfile write/);
    assert.match(r.out, /stale baseline entry \[rawSql\] \(site gone\): shop\/c\.service\.ts\|PatientProfile\|read was 1/);
  } finally { fx.clean(); }
});

test('MUTANT 11: raw SQL from a prisma tooling file is ratcheted; a new tooling write turns it red and tooling never enters delegate entries', () => {
  const fx = withBaseline(BASE_FILES, { tooling: { 'demo/seed.ts': 'await prisma.$executeRawUnsafe(`DELETE FROM "PatientProfile" WHERE sub = $1`, sub);\n' } });
  try {
    const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    assert.deepEqual(b.rawSql.entries.map((e) => `${e.file}|${e.zone}|${e.kind}|${e.via}`), ['prisma/demo/seed.ts|TOOLING|write|rawSql']);
    assert.equal(b.entries.some((e) => e.file.startsWith('prisma/')), false);
    assert.equal(fx.run(['--strict']).code, 0);
    writeFileSync(join(fx.toolingRoot, 'demo', 'other.ts'), 'await db.$executeRawUnsafe(`UPDATE "PatientProfile" SET market = $1`, m);\n');
    const r = fx.run(); assert.equal(r.code, 1); assert.match(r.out, /new call site not in the baseline \[rawSql\]: prisma\/demo\/other\.ts:1 PatientProfile write/);
  } finally { fx.clean(); }
});

test('indirect and rawSql baselines only go down: removing the sites warns, fails --strict, and shrinks on --write-baseline', () => {
  const fx = withBaseline({ ...BASE_FILES, 'shop/c.service.ts': 'export const f = (p: any, sub: string) => p.profileBySub(sub);\n', 'lab/d.service.ts': 'export const q = (tx: any) => tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n' });
  try {
    assert.equal(fx.run(['--strict']).code, 0);
    fx.put('shop/c.service.ts', 'export class C {}\n');
    fx.put('lab/d.service.ts', 'export class D {}\n');
    const loose = fx.run(); assert.equal(loose.code, 0, loose.out);
    assert.match(loose.out, /stale baseline entry \[profileBySub\] \(site gone\): shop\/c\.service\.ts\|PatientProfile\|read/);
    assert.match(loose.out, /stale baseline entry \[rawSql\] \(site gone\): lab\/d\.service\.ts\|PatientProfile\|read/);
    assert.equal(fx.run(['--strict']).code, 1);
    assert.equal(fx.run(['--write-baseline']).code, 0);
    const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    assert.deepEqual([b.indirect.totals.sites, b.rawSql.totals.sites], [0, 0]);
    assert.equal(fx.run(['--strict']).code, 0);
  } finally { fx.clean(); }
});

test('regenerating the baseline keeps reviewer notes on indirect and rawSql entries', () => {
  const fx = withBaseline({ ...BASE_FILES, 'shop/c.service.ts': 'p.profileBySub(sub);\n', 'lab/d.service.ts': 'tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n' });
  try {
    const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    b.indirect.entries[0].note = 'kept indirect'; b.rawSql.entries[0].note = 'kept raw';
    writeFileSync(fx.baselineFile, JSON.stringify(b));
    fx.run(['--write-baseline']);
    const after = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    assert.equal(after.indirect.entries[0].note, 'kept indirect');
    assert.equal(after.rawSql.entries[0].note, 'kept raw');
  } finally { fx.clean(); }
});

test('SHARED-zone profileBySub and raw SQL sites are informational only and never ratchet', () => {
  const fx = withBaseline({ ...BASE_FILES, 'kern/k.service.ts': 'export const f = (p: any, sub: string) => p.profileBySub(sub);\nexport const q = (tx: any) => tx.$queryRaw(Prisma.sql`SELECT sub FROM "PatientProfile"`);\n' });
  try {
    const r = fx.run(['--strict']); assert.equal(r.code, 0, r.out);
    assert.match(r.out, /indirect profileBySub call sites: 0 read\(s\)/);
    assert.match(r.out, /shared-zone \(informational, not ratcheted\): .*indirect 1 site\(s\), raw SQL 1 site\(s\)/);
    const b = JSON.parse(readFileSync(fx.baselineFile, 'utf8'));
    assert.deepEqual([b.indirect.entries.length, b.rawSql.entries.length, b.sharedZoneIndirectInformational.sites, b.sharedZoneRawSqlInformational.sites], [0, 0, 1, 1]);
  } finally { fx.clean(); }
});

test('compare separates indirect and rawSql additions, raises and stale entries from delegate entries', () => {
  const base = { entries: [], indirect: { entries: [{ file: 'shop/a.ts', model: 'PatientProfile', kind: 'read', count: 1 }] }, rawSql: { entries: [{ file: 'lab/b.ts', model: 'PatientProfile', kind: 'read', count: 1 }] } };
  const scan = { entries: [], indirect: [{ file: 'shop/a.ts', model: 'PatientProfile', kind: 'read', count: 2 }], rawSql: [{ file: 'lab/c.ts', model: 'PatientProfile', kind: 'write', count: 1 }] };
  const c = compare(base, scan);
  assert.deepEqual([c.added.length, c.raised.length, c.lowered.length, c.stale.length], [1, 1, 0, 1]);
  const ev = evaluate(c);
  assert.equal(ev.errors.length, 2);
  assert.match(ev.errors.join('\n'), /\[rawSql\]: lab\/c\.ts/);
  assert.match(ev.errors.join('\n'), /count raised \[profileBySub\]: shop\/a\.ts PatientProfile read 1 -> 2/);
  assert.match(ev.warnings.join('\n'), /stale baseline entry \[rawSql\] \(site gone\): lab\/b\.ts/);
});

// ------------------------------------------------------------------ real tree: extended scope is pinned by the committed baseline
test('CLI output reports the three classes and keeps the honesty line', () => {
  const out = []; const code = main(['--check'], (m) => out.push(m));
  const text = out.join('\n');
  assert.equal(code, 0, text);
  assert.match(text, /indirect profileBySub call sites: 0 read\(s\) in 0 file\(s\)/);
  assert.match(text, /raw SQL text naming PatientProfile: 0 site\(s\), 0 write\(s\) in 0 file\(s\)/);
  assert.match(text, /lower bound/); assert.match(text, /NOT MET/);
});

test('real baseline owns the extended scope: no residual indirect profileBySub read; the demo-seed raw write is moved to the PLATFORM demo-data path and removed from the baseline', () => {
  assert.equal(realBaseline.schema, 'ah-c2-identity-consent-reach-baseline/2');
  assert.equal(realBaseline.totals.sites, 24); // Q-308 S3a (32->29 writes), Q-534 S3d (29->28 app-control profile read) and Q-309 S3b (28->24 four ConsentRecord reads via effectiveConsent port)
  assert.equal(realBaseline.totals.writes, 0);
  // Q-306 C10 S3c part 1: the two NotificationPreference reads moved to the comms owner port
  assert.deepEqual(realBaseline.entries.filter((e) => e.model === 'NotificationPreference' && ['growth/lifecycle/send-gate.service.ts', 'passport-v3-g4/link-notification.service.ts'].includes(e.file)), []);
  // Q-534 C10 S3d: send-gate evaluate moved from the indirect profileBySub full row to N1 profileFacts + N7 contactChannelState; no indirect entry remains
  assert.deepEqual(realBaseline.indirect.entries.map((e) => `${e.file}|${e.model}|${e.kind}|${e.via}|${e.count}`), []);
  assert.deepEqual(realBaseline.rawSql.entries.map((e) => `${e.file}|${e.zone}|${e.model}|${e.kind}|${e.via}|${e.count}`), []);
  assert.equal(realBaseline.entries.some((e) => e.file.startsWith('prisma/')), false);
  // Q-534 C10 S3d: app-control's last direct PatientProfile read (R26 optIn) is gone; PatientProfile stays 11 sites in 10 files (createdAt/name/phone class F sites remain)
  assert.equal(realBaseline.entries.some((e) => e.file === 'passport-v3-g3/app-control.service.ts'), false);
  assert.deepEqual(
    [realBaseline.totals.models.PatientProfile.sites, realBaseline.totals.models.PatientProfile.files],
    [11, 10],
  );
  // P12-11a / P12-11b / Q-534 converted sites: no profileBySub or PatientProfile raw SQL left in these files.
  const converted = ['growth/lifecycle/journey-runner.service.ts', 'growth/lifecycle/send-gate.service.ts', 'patient-trust/patient-notice.service.ts', 'records/records.service.ts', 'growth/fraud/calibration.job.ts'];
  const seen = new Set([...realBaseline.indirect.entries, ...realBaseline.rawSql.entries].map((e) => e.file));
  assert.deepEqual(converted.filter((f) => seen.has(f)), []);
  for (const e of [...realBaseline.entries, ...realBaseline.indirect.entries, ...realBaseline.rawSql.entries]) { assert.equal(e.lines.length, e.count); assert.ok(e.verdictBasis); assert.ok(e.lines.every((n) => Number.isInteger(n) && n > 0)); }
  assert.ok(realBaseline.indirect.entries.every((e) => e.via === 'profileBySub' && e.verdict === 'PORT' && e.kind === 'read'));
  assert.equal(realBaseline.rawSql.entries.length, 0, 'Q-535 S3f: the demo seed reset goes through @kiorly/platform/common/demo-data; no TOOLING raw SQL entry remains');
  assert.equal(realBaseline.indirect.totals.sites, 0); assert.equal(realBaseline.rawSql.totals.sites, 0); assert.equal(realBaseline.rawSql.totals.writes, 0); assert.equal(realBaseline.rawSql.totals.files, 0);
});
