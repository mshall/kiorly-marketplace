// Offline tests for the AH-C2 P12-16 PR-1 pay-ledger reach inventory and ratchet: no network, no database, no docker.
// Run: node --test tools/pay-inventory/pay-ledger-reach.test.mjs   (needs the pinned @kiorly/platform source: npm ci / node scripts/bootstrap.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  API_ROOT, DEFAULT_BASELINE, PAY_LEDGER_MODELS, READ_OPS, REPORT_SCHEMA, REPO_ROOT, SCHEMA, SCOPES, WRITE_OPS,
  aggregate, buildBaseline, checkModelList, compare, evaluate, isSource, main, opKind, scanAll, scanDelegateText, scanRawSqlText, scanTree,
  snakeCase, stripComments, totals,
} from './pay-ledger-reach.mjs';
import { platformSrcDir } from '../../scripts/platform-src.mjs';

const PIN = { ref: 'a'.repeat(40), version: '9.9.9' };
const realMap = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
const realLock = JSON.parse(readFileSync(join(REPO_ROOT, 'libs.lock.json'), 'utf8'));
const realBaseline = JSON.parse(readFileSync(DEFAULT_BASELINE, 'utf8'));
const lc = (m) => m[0].toLowerCase() + m.slice(1);

/** A temp three-root fixture: { platform: {rel: text}, marketplace: {...}, tooling: {...} }. */
function fixture({ platform = {}, marketplace = {}, tooling = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pay-ledger-reach-'));
  const put = (base, files) => { const d = join(root, base); mkdirSync(d, { recursive: true }); for (const [rel, text] of Object.entries(files)) { const f = join(d, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); } return d; };
  // The root directory names mirror the real layout: apps/api/src (contains prisma/generated in CI) and apps/api/prisma.
  const fx = { root, platformRoot: put('platform', platform), marketplaceRoot: put('src', marketplace), toolingRoot: put('prisma', tooling), baseline: join(root, 'baseline.json') };
  fx.run = (args = [], deps = {}) => { const out = []; const code = main(args, (m) => out.push(m), { platformRoot: fx.platformRoot, marketplaceRoot: fx.marketplaceRoot, toolingRoot: fx.toolingRoot, pin: PIN, map: realMap, ...deps }); return { code, out: out.join('\n') }; };
  fx.put = put;
  fx.clean = () => rmSync(root, { recursive: true, force: true });
  return fx;
}
const BASIC = {
  platform: { 'pay/pay.service.ts': ['export class P {', '  a() { return this.prisma.paymentIntent.findMany({}); }', '  b() { return tx.refund.create({ data: {} }); }', '}'].join('\n') + '\n' },
  marketplace: { 'growth/job.ts': ['export class J {', '  run() { return this.prisma.payout.count({}); }', '}'].join('\n') + '\n' },
  tooling: { 'demo/seed.ts': ['await prisma.paymentIntent.upsert({});', 'await prisma.$executeRawUnsafe(`DELETE FROM "Refund" WHERE 1=1`);'].join('\n') + '\n' },
};

// ------------------------------------------------------------------ model list and kinds
test('model list: the 19 payLedger models of table-database-map.json, exactly, in order', () => {
  assert.equal(PAY_LEDGER_MODELS.length, 19);
  assert.ok(PAY_LEDGER_MODELS.includes('PaymentIntent'));
  assert.equal(realMap.payLedger.models.length, 19);
  assert.deepEqual(realMap.payLedger.models, PAY_LEDGER_MODELS);
  assert.deepEqual(checkModelList(realMap), []);
});

test('checkModelList rejects a missing, an extra and a reordered model', () => {
  const withExtra = { payLedger: { models: [...PAY_LEDGER_MODELS, 'GrowthTouchQuarantine'] } };
  assert.match(checkModelList(withExtra).join('\n'), /differs from the checker model list/);
  const missing = { payLedger: { models: PAY_LEDGER_MODELS.filter((m) => m !== 'Payout') } };
  assert.match(checkModelList(missing).join('\n'), /Payout/);
  const reordered = { payLedger: { models: [...PAY_LEDGER_MODELS].reverse() } };
  assert.match(checkModelList(reordered).join('\n'), /order differs/);
  assert.match(checkModelList({}).join('\n'), /no payLedger.models list/);
});

test('operation kinds: reads and writes are disjoint, all ops classified, unknown op is null', () => {
  assert.equal(new Set([...READ_OPS, ...WRITE_OPS]).size, READ_OPS.length + WRITE_OPS.length);
  for (const op of READ_OPS) assert.equal(opKind(op), 'read');
  for (const op of WRITE_OPS) assert.equal(opKind(op), 'write');
  assert.equal(opKind('notAnOp'), null);
  assert.equal(opKind('connect'), null);
  assert.equal(opKind(''), null);
  assert.ok(READ_OPS.includes('findMany') && READ_OPS.includes('aggregate') && READ_OPS.includes('groupBy'));
  assert.ok(WRITE_OPS.includes('createMany') && WRITE_OPS.includes('updateMany') && WRITE_OPS.includes('upsert') && WRITE_OPS.includes('deleteMany'));
});

test('snakeCase table spellings', () => {
  assert.equal(snakeCase('PaymentIntent'), 'payment_intent');
  assert.equal(snakeCase('Payout'), 'payout');
  assert.equal(snakeCase('PspSettlementLine'), 'psp_settlement_line');
  assert.equal(snakeCase('LedgerTx'), 'ledger_tx');
  assert.equal(snakeCase('PayOrgProviderPref'), 'pay_org_provider_pref');
  assert.equal(snakeCase('Refund'), 'refund');
});

test('stripComments blanks line and block comments and keeps every newline', () => {
  const t = ['a // x', '/* y', 'z */ b', 'c'].join('\n');
  const s = stripComments(t);
  assert.equal(s.split('\n').length, t.split('\n').length);
  assert.equal(s.split('\n')[0].trim(), 'a');
  assert.ok(!s.includes('x') && !s.includes('y') && !s.includes('z */'));
  assert.ok(s.includes('b') && s.includes('c'));
});

// ------------------------------------------------------------------ delegate scanning
test('scanDelegateText finds camelCase and PascalCase delegate calls with op, kind and exact line', () => {
  const text = [
    'const a = await this.prisma.paymentIntent.findMany({});',
    'const b = await (this.prisma as any).refund.upsert({});',
    'const c = await tx?.payout?.count({});',
    'const d = await PaymentIntent.findUniqueOrThrow({});',
    'const e = await this.prisma\n  .paymentIntent\n  .updateMany({});',
  ].join('\n');
  const s = scanDelegateText(text);
  assert.deepEqual(s.map((x) => [x.model, x.op, x.kind, x.line]), [
    ['PaymentIntent', 'findMany', 'read', 1],
    ['Refund', 'upsert', 'write', 2],
    ['Payout', 'count', 'read', 3],
    ['PaymentIntent', 'findUniqueOrThrow', 'read', 4],
    ['PaymentIntent', 'updateMany', 'write', 6],
  ]);
});

test('scanDelegateText counts two calls on one line twice and keeps line order', () => {
  const line = 'await tx.paymentIntent.update({}); await tx.paymentIntent.findUniqueOrThrow({}); await tx.ledgerEntry.create({});';
  const s = scanDelegateText(line);
  assert.equal(s.length, 3);
  assert.deepEqual(s.map((x) => [x.model, x.op, x.kind, x.line]), [
    ['PaymentIntent', 'update', 'write', 1], ['PaymentIntent', 'findUniqueOrThrow', 'read', 1], ['LedgerEntry', 'create', 'write', 1],
  ]);
});

test('scanDelegateText ignores comments, other models and non-operation properties', () => {
  const text = [
    '// await this.prisma.paymentIntent.findMany({})',
    '/* await tx.refund.create({}) */',
    'const x = await this.prisma.paymentIntent.notAnOp({});',
    'const y = await this.prisma.booking.findMany({});',
    'const z = await this.prisma.paymentIntentLog.findMany({});',
    'const w = await this.prisma.myRefund.create({});',
    'const v = await this.prisma.refundLog.create({});',
    'const u = await this.prisma.refund.update({}); // real call on line 8',
  ].join('\n');
  const s = scanDelegateText(text);
  assert.deepEqual(s.map((x) => [x.model, x.op, x.line]), [['Refund', 'update', 8]]);
});

test('scanDelegateText sees comments inside a method chain without losing the site', () => {
  const s = scanDelegateText('await this.prisma.paymentIntent /* c */ .findMany({});');
  assert.deepEqual(s.map((x) => [x.model, x.op, x.kind]), [['PaymentIntent', 'findMany', 'read']]);
});

test('scanDelegateText is parameterised by model: every one of the 19 models is found, a subset limits the scan', () => {
  const ops = ['findMany', 'findUnique', 'count', 'create', 'updateMany'];
  const text = PAY_LEDGER_MODELS.map((m, i) => `await prisma.${lc(m)}.${ops[i % ops.length]}({});`).join('\n');
  const s = scanDelegateText(text);
  assert.deepEqual(s.map((x) => x.model).sort(), [...PAY_LEDGER_MODELS].sort());
  assert.equal(s.length, 19);
  for (const site of s) assert.equal(site.kind, opKind(site.op));
  const subset = scanDelegateText(text, ['PaymentIntent', 'Refund']);
  assert.deepEqual(subset.map((x) => x.model).sort(), ['PaymentIntent', 'Refund']);
});

test('scanDelegateText PascalCase model name works for every model too', () => {
  for (const m of PAY_LEDGER_MODELS) {
    const s = scanDelegateText(`await prisma.${m}.findFirst({});\n`);
    assert.deepEqual(s.map((x) => [x.model, x.op, x.kind]), [[m, 'findFirst', 'read']]);
  }
});

// ------------------------------------------------------------------ raw SQL scanning
test('scanRawSqlText classifies reads and writes and gives the keyword line', () => {
  const text = [
    'const a = Prisma.sql`SELECT * FROM "PaymentIntent" WHERE id = $1 FOR UPDATE`;',
    'await prisma.$executeRawUnsafe(`DELETE FROM "Refund" WHERE id = $1`);',
    'await prisma.$executeRawUnsafe(`INSERT INTO "LedgerEntry" (id) VALUES (1)`);',
    'await prisma.$executeRawUnsafe(`UPDATE "Payout" SET "amountMinor" = 0`);',
    'await prisma.$executeRawUnsafe(`TRUNCATE TABLE "LedgerTx"`);',
    'await prisma.$executeRawUnsafe(`ALTER TABLE "PspSetting" ADD COLUMN x int`);',
    'await prisma.$executeRawUnsafe(`DROP TABLE "PayLink"`);',
    'await prisma.$executeRawUnsafe(`MERGE INTO "PaymentDispute" USING x ON true`);',
    'const b = Prisma.sql`SELECT l."id" FROM "RewardLot" l JOIN "LedgerEntry" e ON true`;',
  ].join('\n');
  const s = scanRawSqlText(text);
  assert.deepEqual(s.map((x) => [x.model, x.kind, x.line]), [
    ['PaymentIntent', 'read', 1], ['Refund', 'write', 2], ['LedgerEntry', 'write', 3], ['Payout', 'write', 4], ['LedgerTx', 'write', 5],
    ['PspSetting', 'write', 6], ['PayLink', 'write', 7], ['PaymentDispute', 'write', 8], ['LedgerEntry', 'read', 9],
  ]);
});

test('scanRawSqlText accepts snake_case and schema-qualified spellings', () => {
  const text = [
    'db.query(`select * from payment_intent where id = $1`);',
    'db.query(`delete from payment_intent where id = $1`);',
    'db.query(`SELECT * FROM "payment_intent"`);',
    'db.query(`SELECT * FROM public."PaymentIntent"`);',
    'db.query(`SELECT * FROM "public"."payment_intent"`);',
  ].join('\n');
  const s = scanRawSqlText(text);
  assert.deepEqual(s.map((x) => [x.model, x.kind, x.line]), [['PaymentIntent', 'read', 1], ['PaymentIntent', 'write', 2], ['PaymentIntent', 'read', 3], ['PaymentIntent', 'read', 4], ['PaymentIntent', 'read', 5]]);
});

test('scanRawSqlText respects table-name boundaries (no RefundDestinationChoice / PaymentIntentArchive / payment_intent_extra)', () => {
  const text = [
    'SELECT * FROM "RefundDestinationChoice"',
    'SELECT * FROM "PaymentIntentArchive"',
    'SELECT * FROM payment_intent_extra',
    'DELETE FROM "PayoutSchedule"',
    'SELECT * FROM refund_log',
  ].join('\n');
  assert.deepEqual(scanRawSqlText(text), []);
});

test('scanRawSqlText ignores SQL-looking text in comments and code without a table keyword', () => {
  const text = [
    '// DELETE FROM "PaymentIntent" WHERE 1=1',
    '/* SELECT * FROM "Refund" */',
    'const refund = computed(() => from("Refund"));',
    'const payment = { intent: "PaymentIntent" };',
    'const FOR_UPDATE_ONLY = `SELECT * FROM "PaymentIntent" FOR UPDATE`;',
  ].join('\n');
  const s = scanRawSqlText(text);
  // The template literal is a real SELECT of the table (one read); `FOR UPDATE` with no table after it is not a second site.
  assert.deepEqual(s.map((x) => [x.model, x.kind, x.line]), [['PaymentIntent', 'read', 5]]);
});

test('scanRawSqlText counts every table mention (two deletes on one line are two sites)', () => {
  const line = "await prisma.$executeRawUnsafe(`DELETE FROM \"Refund\" WHERE a`); await prisma.$executeRawUnsafe(`DELETE FROM \"Payout\" WHERE b`);";
  const s = scanRawSqlText(line);
  assert.deepEqual(s.map((x) => [x.model, x.kind, x.line]), [['Payout', 'write', 1], ['Refund', 'write', 1]]);
});

test('scanRawSqlText is parameterised by model', () => {
  const text = 'SELECT * FROM "PaymentIntent"; SELECT * FROM "Refund";';
  assert.deepEqual(scanRawSqlText(text).map((x) => x.model).sort(), ['PaymentIntent', 'Refund']);
  assert.deepEqual(scanRawSqlText(text, ['Refund']).map((x) => x.model), ['Refund']);
  assert.deepEqual(scanRawSqlText(text, []), []);
});

// ------------------------------------------------------------------ tree scanning
test('isSource excludes specs, tests, declarations and Prisma test doubles', () => {
  assert.equal(isSource('pay/pay.service.ts'), true);
  assert.equal(isSource('pay/pay.service.spec.ts'), false);
  assert.equal(isSource('pay/pay.service.test.ts'), false);
  assert.equal(isSource('pay/types.d.ts'), false);
  assert.equal(isSource('pay/orchestration/pay-orchestrator.fake-db.ts'), false);
  assert.equal(isSource('pay/notes.md'), false);
});

test('scanTree walks nested dirs, tags the scope and returns posix relative paths; spec/test/d.ts/fake-db files are ignored', () => {
  const fx = fixture({ marketplace: {
    'pay/a.service.ts': 'await prisma.paymentIntent.findMany({});\n',
    'pay/deep/b.service.ts': 'SELECT * FROM "Refund"\n',
    'pay/a.service.spec.ts': 'await prisma.paymentIntent.findMany({}); await prisma.refund.create({});\n',
    'pay/b.unit.spec.ts': 'await prisma.paymentIntent.deleteMany({});\n',
    'pay/c.test.ts': 'await prisma.paymentIntent.count({});\n',
    'pay/types.d.ts': 'await prisma.paymentIntent.count({});\n',
    'pay/orchestration/orch.fake-db.ts': 'await prisma.paymentIntent.update({});\n',
    'readme.md': 'SELECT * FROM "PaymentIntent"',
  } });
  try {
    const r = scanTree({ root: fx.marketplaceRoot, scope: 'marketplace' });
    assert.deepEqual(r.delegates.map((x) => [x.scope, x.file, x.model, x.op, x.line]), [['marketplace', 'pay/a.service.ts', 'PaymentIntent', 'findMany', 1]]);
    assert.deepEqual(r.rawSql.map((x) => [x.scope, x.file, x.model, x.kind]), [['marketplace', 'pay/deep/b.service.ts', 'Refund', 'read']]);
  } finally { fx.clean(); }
});

test('scanTree skips generated Prisma client directories under prisma/ in every scope, but not other generated dirs', () => {
  // The CI `api` job runs `prisma generate`: apps/api/src/prisma/generated(-split) appears as a build output and is gitignored.
  const fx = fixture({ marketplace: {
    'prisma/generated/internal/class.ts': 'PaymentIntent.findMany; PaymentIntent.findUnique; paymentIntent.update; paymentIntent.create;\n',
    'prisma/generated-split/internal/class.ts': 'refund.upsert();\n',
    'growth/generated/real-source.ts': 'await prisma.paymentIntent.findMany({});\n',
  }, tooling: {
    'demo/seed.ts': 'await prisma.paymentIntent.upsert({});\n',
    'generated/client.ts': 'await prisma.paymentIntent.create({});\n',
    'generated-split/client.ts': 'await prisma.paymentIntent.create({});\n',
  } });
  try {
    const m = scanTree({ root: fx.marketplaceRoot, scope: 'marketplace' });
    assert.deepEqual(m.delegates.map((x) => x.file), ['growth/generated/real-source.ts']);
    const t = scanTree({ root: fx.toolingRoot, scope: 'tooling' });
    assert.deepEqual(t.delegates.map((x) => x.file), ['demo/seed.ts']);
  } finally { fx.clean(); }
});

test('scanAll ignores the generated Prisma client sitting under the marketplace root (CI layout) and keeps real source', () => {
  const fx = fixture({ marketplace: {
    'prisma/generated/internal/class.ts': 'PaymentIntent.findMany; PaymentIntent.findUnique; paymentIntent.update; paymentIntent.create;\n',
    'prisma/generated-split/internal/class.ts': 'refund.upsert();\n',
    'growth/job.ts': 'await prisma.payout.count({});\n',
  } });
  try {
    const scan = scanAll({ platformRoot: fx.platformRoot, marketplaceRoot: fx.marketplaceRoot, toolingRoot: fx.toolingRoot });
    assert.deepEqual(scan.delegates.map((x) => `${x.scope}|${x.file}|${x.model}`), ['marketplace|growth/job.ts|Payout']);
    assert.deepEqual(scan.rawSql, []);
  } finally { fx.clean(); }
});

test('scanAll scans the three scopes over injected roots and tags every site', () => {
  const fx = fixture(BASIC);
  try {
    const scan = scanAll({ platformRoot: fx.platformRoot, marketplaceRoot: fx.marketplaceRoot, toolingRoot: fx.toolingRoot });
    assert.deepEqual(scan.delegates.map((x) => `${x.scope}|${x.file}|${x.model}.${x.op}|${x.kind}`).sort(), [
      'marketplace|growth/job.ts|Payout.count|read',
      'platform|pay/pay.service.ts|PaymentIntent.findMany|read',
      'platform|pay/pay.service.ts|Refund.create|write',
      'tooling|demo/seed.ts|PaymentIntent.upsert|write',
    ]);
    // Raw SQL only where an SQL keyword is in front: `tx.refund.create` yields no raw SQL site.
    assert.deepEqual(scan.rawSql.map((x) => `${x.scope}|${x.file}|${x.model}|${x.kind}`).sort(), ['tooling|demo/seed.ts|Refund|write']);
  } finally { fx.clean(); }
});

// ------------------------------------------------------------------ totals and baseline
test('totals counts sites, reads, writes, files per scope and per model', () => {
  const sites = [
    { scope: 'platform', file: 'a.ts', model: 'PaymentIntent', op: 'findMany', kind: 'read', line: 1 },
    { scope: 'platform', file: 'b.ts', model: 'PaymentIntent', op: 'update', kind: 'write', line: 2 },
    { scope: 'marketplace', file: 'a.ts', model: 'Refund', op: 'count', kind: 'read', line: 3 },
    { scope: 'tooling', file: 'c.ts', model: 'Refund', op: 'create', kind: 'write', line: 4 },
  ];
  const t = totals(sites);
  assert.equal(t.sites, 4); assert.equal(t.reads, 2); assert.equal(t.writes, 2); assert.equal(t.files, 4);
  assert.deepEqual(t.models.PaymentIntent, { sites: 2, reads: 1, writes: 1, files: 2 });
  assert.deepEqual(t.models.Refund, { sites: 2, reads: 1, writes: 1, files: 2 });
  assert.deepEqual(totals([]), { sites: 0, reads: 0, writes: 0, files: 0, models: {} });
});

test('buildBaseline stores schema, 19 models, pin, sorted site lists and matching totals; compare against itself is clean', () => {
  const fx = fixture(BASIC);
  try {
    const scan = scanAll({ platformRoot: fx.platformRoot, marketplaceRoot: fx.marketplaceRoot, toolingRoot: fx.toolingRoot });
    const b = buildBaseline({ scan, pin: PIN });
    assert.equal(b.schema, SCHEMA);
    assert.equal(b.label, 'CODE-READ');
    assert.deepEqual(b.models, PAY_LEDGER_MODELS);
    assert.deepEqual(b.pin, { platformRef: PIN.ref, platformVersion: PIN.version });
    assert.equal(b.delegates.length, 4);
    assert.equal(b.rawSql.length, 1);
    assert.deepEqual(b.totals.delegates, totals(scan.delegates));
    assert.deepEqual(b.totals.rawSql, totals(scan.rawSql));
    assert.deepEqual(b.delegates.map((x) => x.scope), ['marketplace', 'platform', 'platform', 'tooling']);
    const copy = JSON.parse(JSON.stringify(b));
    const cmp = compare(copy, scan);
    assert.deepEqual([cmp.added.length, cmp.raised.length, cmp.lowered.length, cmp.stale.length], [0, 0, 0, 0]);
    assert.deepEqual(evaluate(cmp), { errors: [], warnings: [] });
  } finally { fx.clean(); }
});

// ------------------------------------------------------------------ comparison and ratchet
function scanOf(sites, rawSql = []) { return { delegates: sites, rawSql }; }
const dSite = (o = {}) => ({ scope: 'platform', file: 'pay/a.ts', model: 'PaymentIntent', op: 'findMany', kind: 'read', line: 1, ...o });
function withBaseline(scan, pin = PIN) { return buildBaseline({ scan, pin }); }

test('compare: an added delegate site in each scope fails with the scope-specific hint', () => {
  const base = withBaseline(scanOf([dSite()]));
  for (const [scope, hint] of [['marketplace', /never add it to the baseline/], ['platform', /pin-bump PR only after review/], ['tooling', /demo tooling grew/]]) {
    const cur = scanOf([dSite(), dSite({ scope, file: 'x/y.ts', line: 9 })]);
    const cmp = compare(base, cur);
    assert.equal(cmp.added.length, 1); assert.equal(cmp.added[0].scope, scope);
    const { errors } = evaluate(cmp);
    assert.equal(errors.length, 1); assert.match(errors[0], /new site not in the baseline/); assert.match(errors[0], hint);
  }
});

test('compare: a raised count in the same file/model/kind fails; a lowered count is a warning only until --strict', () => {
  const base = withBaseline(scanOf([dSite()]));
  const raised = compare(base, scanOf([dSite(), dSite({ line: 7 })]));
  assert.equal(raised.raised.length, 1); assert.equal(raised.raised[0].baseline, 1); assert.equal(raised.raised[0].count, 2);
  assert.match(evaluate(raised).errors[0], /count raised.*x2 \(was 1, lines 1,7\)/);
  const lowered = compare(withBaseline(scanOf([dSite(), dSite({ line: 2 }), dSite({ line: 3 })])), scanOf([dSite()]));
  assert.equal(lowered.lowered.length, 1); assert.deepEqual(lowered.lowered[0].was, 3); assert.deepEqual(lowered.lowered[0].now, 1);
  assert.deepEqual(evaluate(lowered).errors, []); assert.equal(evaluate(lowered).warnings.length, 1);
  const strict = evaluate(lowered, { strict: true });
  assert.equal(strict.errors.length, 1); assert.match(strict.errors[0], /^strict: improved/);
});

test('compare: a vanished site is stale (warning, strict error); a different model/kind is not counted as the old one', () => {
  const base = withBaseline(scanOf([dSite(), dSite({ model: 'Refund', kind: 'write', op: 'create', line: 2 })]));
  const cmp = compare(base, scanOf([dSite(), dSite({ model: 'Payout', kind: 'write', op: 'create', line: 2 })]));
  assert.equal(cmp.stale.length, 1); assert.equal(cmp.stale[0].model, 'Refund');
  assert.equal(cmp.added.length, 1); assert.equal(cmp.added[0].model, 'Payout');
  assert.ok(evaluate(cmp).warnings.some((w) => /^stale baseline entry/.test(w)));
  assert.ok(evaluate(cmp, { strict: true }).errors.some((e) => /^strict: stale baseline entry/.test(e)));
});

test('compare: scopes are separate ratchet keys even when the relative path is identical', () => {
  const base = withBaseline(scanOf([dSite({ scope: 'platform', file: 'same/file.ts' })]));
  const cmp = compare(base, scanOf([dSite({ scope: 'marketplace', file: 'same/file.ts' })]));
  assert.equal(cmp.added.length, 1); assert.equal(cmp.added[0].scope, 'marketplace');
  assert.equal(cmp.stale.length, 1); assert.equal(cmp.stale[0].scope, 'platform');
  assert.equal(cmp.raised.length, 0);
  const both = compare(base, scanOf([dSite({ scope: 'platform', file: 'same/file.ts' }), dSite({ scope: 'marketplace', file: 'same/file.ts' })]));
  assert.equal(both.added.length, 1); assert.equal(both.raised.length, 0); assert.equal(both.stale.length, 0);
});

test('compare: a raw SQL site is a separate class from a delegate site in the same scope/file/model/kind', () => {
  const base = withBaseline(scanOf([dSite()], []));
  const r = { scope: 'platform', file: 'pay/a.ts', model: 'PaymentIntent', kind: 'read', line: 1 };
  const cmp = compare(base, scanOf([dSite()], [r]));
  assert.equal(cmp.added.length, 1); assert.equal(cmp.added[0].via, 'rawSql');
  assert.match(evaluate(cmp).errors[0], /\[rawSql\]/);
  const second = compare(withBaseline(scanOf([], [r])), scanOf([], [r, { ...r, line: 5 }]));
  assert.equal(second.raised.length, 1); assert.equal(second.raised[0].via, 'rawSql'); assert.match(evaluate(second).errors[0], /count raised \[rawSql\]/);
});

test('compare: a clean scan has no findings and aggregate keys carry counts and lines', () => {
  const sites = [dSite(), dSite({ line: 4, op: 'findUnique' }), dSite({ model: 'Refund', op: 'create', kind: 'write', file: 'pay/b.ts' })];
  const scan = scanOf(sites);
  const cmp = compare(withBaseline(scan), scan);
  assert.deepEqual([cmp.added.length, cmp.raised.length, cmp.lowered.length, cmp.stale.length], [0, 0, 0, 0]);
  const agg = aggregate(sites, 'delegate');
  const e = agg.get('delegate|platform|pay/a.ts|PaymentIntent|read');
  assert.equal(e.count, 2); assert.deepEqual([...e.lines].sort((a, b) => a - b), [1, 4]); assert.deepEqual([...e.ops].sort(), ['findMany', 'findUnique']);
});

// ------------------------------------------------------------------ CLI on fixtures
test('main --write-baseline writes a baseline with the scanned totals and pin; --check then passes', () => {
  const fx = fixture(BASIC);
  try {
    const w = fx.run(['--write-baseline', '--baseline', fx.baseline]);
    assert.equal(w.code, 0);
    assert.match(w.out, /baseline written: 4 site\(s\) \(2 read, 2 write\) in 3 file\(s\) delegates, 1 site\(s\) \(0 read, 1 write\) in 1 file\(s\) raw SQL/);
    assert.ok(existsSync(fx.baseline));
    const b = JSON.parse(readFileSync(fx.baseline, 'utf8'));
    assert.equal(b.schema, SCHEMA); assert.deepEqual(b.pin, { platformRef: PIN.ref, platformVersion: PIN.version });
    const c = fx.run(['--check', '--baseline', fx.baseline]);
    assert.equal(c.code, 0); assert.match(c.out, /pay-ledger-reach: 4 site\(s\)/); assert.match(c.out, /result: PASS/);
    assert.match(c.out, /marketplace +delegates +1 \(1 read, 0 write\) in 1 file\(s\); raw SQL 0/);
    assert.match(c.out, /platform +delegates +2 \(1 read, 1 write\) in 1 file\(s\); raw SQL 0/);
    assert.match(c.out, /tooling +delegates +1 \(0 read, 1 write\) in 1 file\(s\); raw SQL 1 \(0 read, 1 write\) in 1 file\(s\)/);
  } finally { fx.clean(); }
});

test('main fails (exit 1) when a new Marketplace-resident delegate is added; --out carries the errors', () => {
  const fx = fixture(BASIC);
  try {
    assert.equal(fx.run(['--write-baseline', '--baseline', fx.baseline]).code, 0);
    fx.put('src', { 'growth/new.ts': 'export const x = () => prisma.paymentIntent.findMany({});\n' });
    const outFile = join(fx.root, 'report.json');
    const r = fx.run(['--check', '--baseline', fx.baseline, '--out', outFile]);
    assert.equal(r.code, 1);
    assert.match(r.out, /FAIL: new site not in the baseline: marketplace\/growth\/new\.ts:1 PaymentIntent read \(findMany\) x1: a Marketplace-resident money-table access was added/);
    assert.match(r.out, /result: FAIL \(1\)/);
    const report = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.equal(report.schema, REPORT_SCHEMA); assert.equal(report.errors.length, 1); assert.equal(report.totals.delegates.sites, 5);
  } finally { fx.clean(); }
});

test('main fails (exit 1) when a count is raised in an existing file or a raw SQL mention is added', () => {
  const fx = fixture(BASIC);
  try {
    assert.equal(fx.run(['--write-baseline', '--baseline', fx.baseline]).code, 0);
    fx.put('platform', { 'pay/pay.service.ts': ['export class P {', '  a() { return this.prisma.paymentIntent.findMany({}); }', '  b() { return tx.refund.create({ data: {} }); }', '  c() { return this.prisma.paymentIntent.count({}); }', '}'].join('\n') + '\n' });
    const r1 = fx.run(['--baseline', fx.baseline]);
    assert.equal(r1.code, 1); assert.match(r1.out, /FAIL: count raised: platform\/pay\/pay\.service\.ts PaymentIntent read x2 \(was 1/);
    assert.equal(fx.run(['--write-baseline', '--baseline', fx.baseline]).code, 0);
    fx.put('src', { 'growth/job.ts': ['export class J {', '  run() { return this.prisma.payout.count({}); }', '  raw() { return this.prisma.$queryRawUnsafe(`SELECT * FROM "PaymentIntent"`); }', '}'].join('\n') + '\n' });
    const r2 = fx.run(['--baseline', fx.baseline]);
    assert.equal(r2.code, 1); assert.match(r2.out, /FAIL: new site not in the baseline \[rawSql\]: marketplace\/growth\/job\.ts:3 PaymentIntent read x1/);
  } finally { fx.clean(); }
});

test('main: lowered counts and stale entries pass with warnings; --strict makes them fail', () => {
  const fx = fixture(BASIC);
  try {
    assert.equal(fx.run(['--write-baseline', '--baseline', fx.baseline]).code, 0);
    fx.put('platform', { 'pay/pay.service.ts': 'export class P {\n  a() { return this.prisma.paymentIntent.findMany({}); }\n}\n' });
    const r = fx.run(['--check', '--baseline', fx.baseline]);
    assert.equal(r.code, 0); assert.match(r.out, /warning: stale baseline entry \(site gone\): platform\/pay\/pay\.service\.ts\|Refund\|write was x1/); assert.match(r.out, /result: PASS/);
    const s = fx.run(['--strict', '--baseline', fx.baseline]);
    assert.equal(s.code, 1); assert.match(s.out, /FAIL: strict: stale baseline entry/);
  } finally { fx.clean(); }
});

test('main: a moved platform pin is a warning and fails only under --strict; the snapshot is never silently current', () => {
  const fx = fixture(BASIC);
  try {
    assert.equal(fx.run(['--write-baseline', '--baseline', fx.baseline]).code, 0);
    const moved = { ref: 'b'.repeat(40), version: '9.9.10' };
    const r = fx.run(['--check', '--baseline', fx.baseline], { pin: moved });
    assert.equal(r.code, 0); assert.match(r.out, /warning: platform pin moved: baseline is at 9\.9\.9 \(aaaaaaaaaa\), libs\.lock\.json is at 9\.9\.10 \(bbbbbbbbbb\): the snapshot is stale, regenerate after review/);
    const s = fx.run(['--strict', '--baseline', fx.baseline], { pin: moved });
    assert.equal(s.code, 1); assert.match(s.out, /FAIL: platform pin moved/);
  } finally { fx.clean(); }
});

test('main: usage and input errors return exit 2 (unknown arg, missing value, missing baseline, bad schema, missing roots)', () => {
  const fx = fixture(BASIC);
  try {
    assert.equal(fx.run(['--nope']).code, 2);
    assert.match(fx.run(['--baseline']).out, /usage error: --baseline needs a value/);
    assert.match(fx.run(['--out']).out, /usage error: --out needs a value/);
    assert.match(fx.run(['--platform-dir']).out, /usage error: --platform-dir needs a value/);
    const missing = fx.run(['--check', '--baseline', join(fx.root, 'nope.json')]);
    assert.equal(missing.code, 2); assert.match(missing.out, /baseline unreadable/);
    writeFileSync(fx.baseline, '{"schema":"wrong/9"}');
    const wrong = fx.run(['--check', '--baseline', fx.baseline]);
    assert.equal(wrong.code, 2); assert.match(wrong.out, /baseline schema wrong\/9 is not ah-c2-pay-ledger-reach-baseline\/1/);
    assert.equal(fx.run(['--write-baseline', '--baseline', fx.baseline]).code, 0);
    const gone = fx.run(['--check', '--baseline', fx.baseline, '--platform-dir', join(fx.root, 'does-not-exist')]);
    assert.equal(gone.code, 2); assert.match(gone.out, /input error:/);
  } finally { fx.clean(); }
});

test('main: a baseline model list that differs from the checker is a failure (regenerate after review)', () => {
  const fx = fixture(BASIC);
  try {
    assert.equal(fx.run(['--write-baseline', '--baseline', fx.baseline]).code, 0);
    const b = JSON.parse(readFileSync(fx.baseline, 'utf8'));
    b.models = b.models.filter((m) => m !== 'Payout');
    writeFileSync(fx.baseline, JSON.stringify(b));
    const r = fx.run(['--check', '--baseline', fx.baseline]);
    assert.equal(r.code, 1); assert.match(r.out, /FAIL: baseline model list differs from the checker model list/);
  } finally { fx.clean(); }
});

// ------------------------------------------------------------------ real tree pins (needs the pinned platform source)
test('committed baseline is a valid snapshot and a fresh scan of the real source has no added or raised entry (--check exit 0)', () => {
  const platformRoot = platformSrcDir(); // throws with an actionable message when npm ci / bootstrap has not run
  const scan = scanAll({ platformRoot });
  const pin = { ref: realLock.platform.ref, version: realLock.platform.version };
  const fresh = buildBaseline({ scan, pin });
  assert.equal(realBaseline.schema, SCHEMA);
  assert.equal(realBaseline.label, 'CODE-READ');
  assert.deepEqual(realBaseline.models, PAY_LEDGER_MODELS);
  assert.match(realBaseline.pin.platformRef, /^[0-9a-f]{40}$/);
  assert.match(realBaseline.pin.platformVersion, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(totals(realBaseline.delegates), realBaseline.totals.delegates);
  assert.deepEqual(totals(realBaseline.rawSql), realBaseline.totals.rawSql);
  // The committed snapshot may lag a moved pin or an improvement (warnings), but never an added or raised entry.
  assert.equal(fresh.schema, SCHEMA);
  const cmp = compare(realBaseline, scan);
  assert.deepEqual(cmp.added, []);
  assert.deepEqual(cmp.raised, []);
  const out = [];
  const code = main(['--check'], (m) => out.push(m), { platformRoot });
  assert.equal(code, 0, out.join('\n'));
  assert.match(out.join('\n'), /result: PASS/);
  if (realBaseline.pin.platformRef !== pin.ref) assert.match(out.join('\n'), /warning: platform pin moved/);
});

test('real-tree pins at platform 0.86.0: PaymentIntent platform counts reproduce W799 + P12-16 PR-2 (BC 0.82.0 #233 added 6 owner read sites) (151 sites, 94 reads, 57 writes, 22 files)', () => {
  const platform = realBaseline.delegates.filter((s) => s.scope === 'platform' && s.model === 'PaymentIntent');
  const t = totals(platform);
  assert.deepEqual({ sites: t.sites, reads: t.reads, writes: t.writes, files: t.files }, { sites: 151, reads: 94, writes: 57, files: 22 });
  // W799 section 2.1: the 8 caller reads outside pay are exactly the modules commissions 2, enterprise-ops 1, family-hub 1, finance-documents 1, ops 2, patient-pay 1.
  const callers = platform.filter((s) => !s.file.startsWith('pay/'));
  assert.equal(callers.length, 8);
  const byModule = {}; for (const s of callers) { const m = s.file.split('/')[0]; byModule[m] = (byModule[m] ?? 0) + 1; }
  assert.deepEqual(byModule, { commissions: 2, 'enterprise-ops': 1, 'family-hub': 1, 'finance-documents': 1, ops: 2, 'patient-pay': 1 });
  // W799 section 2.3 per-file totals for PaymentIntent, reproduced at the pinned source.
  const byFile = {}; for (const s of platform) byFile[s.file] = (byFile[s.file] ?? 0) + 1;
  assert.deepEqual(byFile, {
    'commissions/commission-query.service.ts': 1, 'commissions/commission-settlement.service.ts': 1, 'enterprise-ops/patient-account-lookup.ts': 1,
    'family-hub/family-hub.service.ts': 1, 'finance-documents/finance-documents.service.ts': 1, 'ops/control-center-patient-admin.service.ts': 1,
    'ops/internal-dashboards.service.ts': 1, 'patient-pay/patient-pay.service.ts': 1, 'pay/dev-pay.controller.ts': 3,
    'pay/orchestration/pay-control-center.controller.ts': 7, 'pay/orchestration/pay-control-plane.service.ts': 2, 'pay/orchestration/pay-link-reconcile.ts': 3,
    'pay/orchestration/pay-orchestrator.service.ts': 37, 'pay/orchestration/pay-started-sweeper.ts': 1, 'pay/pay-ledger.ts': 1, 'pay/pay-order.handle.ts': 2,
    'pay/pay-payouts.service.ts': 1, 'pay/pay-reads.handle.ts': 12, 'pay/pay-reconcile.service.ts': 5, 'pay/pay-unified.service.ts': 5,
    'pay/pay.service.ts': 63, 'pay/refund-destination.service.ts': 1,
  });
  // The test double (pay-orchestrator.fake-db.ts) is excluded; including it would add one site and break the recorded 22-file count.
  assert.ok(!realBaseline.delegates.some((s) => s.file.includes('fake-db')));
});

test('real-tree pins: the Marketplace residue (M-1 delegate, M-2/M-3/M-4 raw SQL) and the demo tooling inventory', () => {
  const md = realBaseline.delegates.filter((s) => s.scope === 'marketplace');
  assert.deepEqual(md.map((s) => [s.file, s.line, s.model, s.op, s.kind]), [['revenue-assurance/ra-finance.service.ts', 176, 'PaymentIntent', 'findUnique', 'read']]);
  const mr = realBaseline.rawSql.filter((s) => s.scope === 'marketplace');
  assert.deepEqual(mr.map((s) => [s.file, s.line, s.model, s.kind]), [
    ['growth/corporate/corporate-benefit.service.ts', 131, 'PaymentIntent', 'read'],
    ['growth/rewards/reward-expiry.job.ts', 73, 'PaymentIntent', 'read'],
    ['growth/rewards/reward-expiry.job.ts', 75, 'PaymentIntent', 'read'],
    ['growth/rewards/reward-reconcile.job.ts', 56, 'PaymentIntent', 'read'],
    ['growth/rewards/reward-reconcile.job.ts', 65, 'Refund', 'read'],
  ]);
  const td = totals(realBaseline.delegates.filter((s) => s.scope === 'tooling'));
  assert.deepEqual({ sites: td.sites, reads: td.reads, writes: td.writes, files: td.files }, { sites: 10, reads: 3, writes: 7, files: 2 });
  const tr = totals(realBaseline.rawSql.filter((s) => s.scope === 'tooling'));
  // Q-535 S3f: the demo reset no longer carries raw SQL; it removes marked rows through @kiorly/platform/common/demo-data.
  assert.deepEqual({ sites: tr.sites, reads: tr.reads, writes: tr.writes, files: tr.files }, { sites: 0, reads: 0, writes: 0, files: 0 });
});

test('real-tree pins: headline totals at platform 0.86.0', () => {
  const d = realBaseline.totals.delegates; const r = realBaseline.totals.rawSql;
  assert.deepEqual({ sites: d.sites, reads: d.reads, writes: d.writes, files: d.files }, { sites: 359, reads: 227, writes: 132, files: 32 });
  assert.deepEqual({ sites: r.sites, reads: r.reads, writes: r.writes, files: r.files }, { sites: 25, reads: 25, writes: 0, files: 6 });
  assert.equal(Object.keys(d.models).length, 19);
  assert.deepEqual(d.models.PaymentIntent, { sites: 154, reads: 95, writes: 59, files: 25 });
  assert.deepEqual(d.models.Refund, { sites: 32, reads: 22, writes: 10, files: 11 });
  assert.deepEqual(d.models.Payout, { sites: 23, reads: 17, writes: 6, files: 9 });
  assert.deepEqual(d.models.LedgerTx, { sites: 15, reads: 10, writes: 5, files: 7 });
  // All three scopes are in the snapshot under fixed names.
  assert.deepEqual([...new Set(realBaseline.delegates.map((s) => s.scope))].sort(), [...SCOPES].sort());
});
