#!/usr/bin/env node
// AH-C2 P12-16 PR-1: read-only inventory and count ratchet for the 19 Pay-ledger money tables.
// Offline and static: no network, no database, no TEST/LIVE/AWS host, nothing executed from the scanned code.
//
//   node tools/pay-inventory/pay-ledger-reach.mjs [--check] [--strict] [--out <report.json>]
//   node tools/pay-inventory/pay-ledger-reach.mjs --write-baseline [--baseline <file>]
//   node tools/pay-inventory/pay-ledger-reach.mjs [--check] --platform-dir <dir> [--baseline <file>]
//
// What it counts (two classes, three scopes, ratcheted by count; the baseline is pay-ledger-reach-baseline.json):
//  delegates: call sites of the Prisma delegates of the 19 payLedger models in apps/api/boundaries/table-database-map.json
//             (PaymentIntent and the other 18), matched as (camelCase delegate | PascalCase model) + optional chaining + Prisma operation
//             (findMany/findFirst/findFirstOrThrow/findUnique/findUniqueOrThrow/findRaw/count/aggregate/aggregateRaw/groupBy = read;
//              create/createMany/createManyAndReturn/update/updateMany/updateManyAndReturn/upsert/delete/deleteMany/deleteManyAndReturn = write).
//             One site per call expression; two calls on one line are two sites. Nested `include`/join reads of another money table are NOT counted.
//  rawSql:   raw SQL text whose SQL keyword is immediately followed by the table name (FROM/JOIN/INTO = read;
//             INSERT INTO/UPDATE/DELETE FROM/TRUNCATE [TABLE]/ALTER TABLE/DROP TABLE/MERGE INTO = write). Table spellings: the quoted Prisma model
//             name ("PaymentIntent") or the snake_case form (payment_intent), optionally schema-qualified.
// Scopes:
//  platform     the installed @kiorly/platform source at the commit pinned in libs.lock.json (backend-components; the Pay owner engine and the
//               other shared modules). Read from node_modules/@kiorly/platform/src (or --platform-dir); never fetched by this script.
//  marketplace  apps/api/src (Marketplace-resident zone code).
//  tooling      apps/api/prisma/**/*.ts (demo seed/reset TypeScript tooling; generated client and .sql migrations excluded).
// Not scanned: *.spec.ts, *.test.ts, *.d.ts, *.fake-db.ts (test doubles), the generated Prisma client output (prisma/generated and
// prisma/generated-split under apps/api/src or apps/api/prisma, written by `prisma generate` in CI), .sql migrations, apps/api/test*,
// apps/api/scripts, anything outside the three roots, runtime-built or split SQL, other tables, any code reached through another identifier.
// A non-SQL string that happens to read like SQL naming a money table can be a false positive; it is reported, never hidden.
//
// Ratchet: entries are keyed (via, scope, file, model, kind) and compared by site count. A key absent from the baseline or a count above the
// baseline fails. Lower counts and stale baseline entries are warnings; --strict makes them fail so the baseline must shrink with the code.
// A libs.lock.json platform pin different from the baseline pin is a warning (the snapshot is stale); --strict makes it fail.
// Regenerate with --write-baseline only to LOWER counts or to record a reviewed finding (a platform pin bump should regenerate the snapshot
// in the same reviewed PR, otherwise the pin move stays a warning and the old lines are informational). Never add a Marketplace-resident
// site: route it through the owner port/command instead (P12-16 PR-2..PR-5).
// Exit codes: 0 pass, 1 ratchet violated or (with --strict) baseline drift, 2 usage or input error.
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { platformSrcDir } from '../../scripts/platform-src.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');
export const API_ROOT = join(REPO_ROOT, 'apps', 'api');
export const DEFAULT_BASELINE = join(HERE, 'pay-ledger-reach-baseline.json');
export const SCHEMA = 'ah-c2-pay-ledger-reach-baseline/1';
export const REPORT_SCHEMA = 'ah-c2-pay-ledger-reach-report/1';
export const SCOPES = ['platform', 'marketplace', 'tooling'];

/** The 19 payLedger models of apps/api/boundaries/table-database-map.json (payLedger.models). A model-list drift fails the check. */
export const PAY_LEDGER_MODELS = [
  'LedgerEntry', 'LedgerTx', 'PayFraudAssessment', 'PayKillSwitch', 'PayLink', 'PayLinkIssue', 'PayMatchSignal', 'PayOrgProviderPref',
  'PayRoutingDecision', 'PayWebhookInbox', 'PaymentAttempt', 'PaymentDispute', 'PaymentIntent', 'PaymentMethodToken', 'Payout',
  'PspSetting', 'PspSettlementFile', 'PspSettlementLine', 'Refund',
];

export const READ_OPS = ['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'findRaw', 'count', 'aggregate', 'aggregateRaw', 'groupBy'];
export const WRITE_OPS = ['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany', 'deleteManyAndReturn'];
const READ = new Set(READ_OPS);
const WRITE = new Set(WRITE_OPS);
export const opKind = (op) => (READ.has(op) ? 'read' : WRITE.has(op) ? 'write' : null);
const lcFirst = (m) => m[0].toLowerCase() + m.slice(1);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Prisma model -> snake_case table spelling (PaymentIntent -> payment_intent, Payout -> payout). */
export const snakeCase = (m) => m.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

// ------------------------------------------------------------------ scanning
/** Blank out comments, keeping every newline so line numbers stay exact. */
export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre) => (pre !== undefined ? pre : '') + m.slice((pre ?? '').length).replace(/[^\n]/g, ' '));
}

/** Prisma delegate call sites of the given models in one file: [{ model, op, kind, line }]. */
export function scanDelegateText(text, models = PAY_LEDGER_MODELS) {
  const byName = new Map();
  for (const m of models) { byName.set(lcFirst(m), m); byName.set(m, m); }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
  const ops = [...READ_OPS, ...WRITE_OPS].sort((a, b) => b.length - a.length).map(escapeRe);
  const re = new RegExp(`\\b(${names.join('|')})\\s*\\??\\.\\s*(${ops.join('|')})\\b`, 'g');
  const clean = stripComments(text);
  const sites = [];
  for (const m of clean.matchAll(re)) {
    const model = byName.get(m[1]);
    if (!model) continue;
    const kind = opKind(m[2]);
    if (!kind) continue;
    const line = clean.slice(0, m.index).split('\n').length;
    sites.push({ model, op: m[2], kind, line });
  }
  // Stable sort by line only: sites on the same line keep their source order (matchAll already walks the file left to right).
  return sites.sort((a, b) => a.line - b.line);
}

const RAW_SQL_WRITE_KW = /^(?:insert|delete|update|truncate|alter|drop|merge)/i;
/** Raw SQL table reference for one model: quoted exact Prisma name ("PaymentIntent") or the snake_case spelling (payment_intent), optionally schema-qualified. */
function rawSqlPattern(model) {
  const snake = snakeCase(model);
  return String.raw`(?:"${escapeRe(model)}"|["\x60]?${escapeRe(snake)}["\x60]?)`;
}
/**
 * Raw SQL text naming a money table in keyword position: one site per SQL keyword + table mention.
 * FROM/JOIN/INTO read; INSERT INTO/UPDATE/DELETE FROM/TRUNCATE [TABLE]/ALTER TABLE/DROP TABLE/MERGE INTO write.
 */
export function scanRawSqlText(text, models = PAY_LEDGER_MODELS) {
  const clean = stripComments(text);
  const sites = [];
  for (const model of models) {
    const ref = String.raw`(?:["\x60]?[A-Za-z_]\w*["\x60]?\s*\.\s*)?${rawSqlPattern(model)}(?![\w$])`;
    const re = new RegExp(String.raw`\b(insert\s+into|delete\s+from|update|truncate(?:\s+table)?|alter\s+table|drop\s+table|merge\s+into|from|join|into)\s+(?:only\s+)?${ref}`, 'gi');
    for (const m of clean.matchAll(re)) {
      const kind = RAW_SQL_WRITE_KW.test(m[1]) ? 'write' : 'read';
      const line = clean.slice(0, m.index).split('\n').length;
      sites.push({ model, kind, line });
    }
  }
  return sites.sort((a, b) => a.line - b.line || a.model.localeCompare(b.model) || a.kind.localeCompare(b.kind));
}

// Generated Prisma client output is never source: the schema generator writes apps/api/src/prisma/generated and
// generated-split (and an older tooling layout generated it under apps/api/prisma). Skip those build outputs in every scope.
const isGeneratedPrismaDir = (parentDir, name) => basename(parentDir) === 'prisma' && (name === 'generated' || name === 'generated-split');
function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (isGeneratedPrismaDir(dir, e.name)) continue; out.push(...walk(p)); }
    else out.push(p);
  }
  return out;
}
export const isSource = (f) => f.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(f) && !/\.fake-db\.ts$/.test(f);

/**
 * Scan one tree root. Returns { delegates, rawSql } with paths relative to root (posix), tagged with the scope.
 * `files` may be passed for fixtures; otherwise the root is walked and source files selected.
 */
export function scanTree({ root, scope, models = PAY_LEDGER_MODELS, files }) {
  const list = files ?? walk(root).filter(isSource);
  const delegates = []; const rawSql = [];
  for (const abs of list) {
    const rel = relative(root, abs).split('\\').join('/');
    const text = readFileSync(abs, 'utf8');
    for (const s of scanDelegateText(text, models)) delegates.push({ scope, file: rel, ...s });
    for (const s of scanRawSqlText(text, models)) rawSql.push({ scope, file: rel, ...s });
  }
  return { delegates, rawSql };
}

/** Scan all three scopes. Roots are injectable for tests; defaults are the real source roots. */
export function scanAll({ platformRoot, marketplaceRoot = join(API_ROOT, 'src'), toolingRoot = join(API_ROOT, 'prisma'), models = PAY_LEDGER_MODELS }) {
  const platform = scanTree({ root: platformRoot, scope: 'platform', models });
  const marketplace = scanTree({ root: marketplaceRoot, scope: 'marketplace', models });
  const tooling = scanTree({ root: toolingRoot, scope: 'tooling', models });
  return {
    delegates: [...platform.delegates, ...marketplace.delegates, ...tooling.delegates],
    rawSql: [...platform.rawSql, ...marketplace.rawSql, ...tooling.rawSql],
  };
}

export const siteOrder = (a, b) => a.scope.localeCompare(b.scope) || a.file.localeCompare(b.file) || a.line - b.line
  || a.model.localeCompare(b.model) || (a.op ?? '').localeCompare(b.op ?? '') || a.kind.localeCompare(b.kind);
export const sortSites = (sites) => [...sites].sort(siteOrder);

/** Totals per model and kind over a site list (scope:file counts a file once per scope); the inventory's headline numbers. */
export function totals(sites) {
  const byModel = {}; let reads = 0; let writes = 0; const files = new Set();
  for (const s of sites) {
    const m = (byModel[s.model] ??= { reads: 0, writes: 0, files: new Set() });
    if (s.kind === 'read') { m.reads++; reads++; } else { m.writes++; writes++; }
    m.files.add(`${s.scope}|${s.file}`); files.add(`${s.scope}|${s.file}`);
  }
  const models = Object.fromEntries(Object.entries(byModel).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, { sites: v.reads + v.writes, reads: v.reads, writes: v.writes, files: v.files.size }]));
  return { sites: sites.length, reads, writes, files: files.size, models };
}

// ------------------------------------------------------------------ baseline
/** Validate the checker model list against the committed table map: payLedger.models must equal the 19 names, in order. */
export function checkModelList(map, models = PAY_LEDGER_MODELS) {
  const errors = [];
  const ledger = map?.payLedger?.models;
  if (!Array.isArray(ledger) || !ledger.length) errors.push('table-database-map.json has no payLedger.models list');
  else {
    const a = [...ledger].sort(); const b = [...models].sort();
    if (a.join() !== b.join()) errors.push(`payLedger.models (${ledger.length}) differs from the checker model list (${models.length}): ${ledger.filter((m) => !models.includes(m)).join(', ') || '-'} vs ${models.filter((m) => !ledger.includes(m)).join(', ') || '-'}`);
    else if (ledger.join() !== models.join()) errors.push('payLedger.models order differs from the checker model list: keep them identical so the baseline model order is stable');
  }
  return errors;
}

export function buildBaseline({ scan, models = PAY_LEDGER_MODELS, pin }) {
  const delegates = sortSites(scan.delegates ?? []);
  const rawSql = sortSites(scan.rawSql ?? []);
  return {
    schema: SCHEMA,
    label: 'CODE-READ',
    doc: 'Read-only inventory and count ratchet of the 19 payLedger money tables (apps/api/boundaries/table-database-map.json payLedger.models). Two classes: `delegates` = Prisma delegate call sites per model and kind (read/write) with the operation and line; `rawSql` = raw SQL text where a SQL keyword is immediately followed by the table name (FROM/JOIN/INTO read; INSERT INTO/UPDATE/DELETE FROM/TRUNCATE/ALTER/DROP/MERGE write). Three scopes: `platform` = the installed @kiorly/platform source at the libs.lock.json pin (backend-components; Pay owner engine and shared modules), `marketplace` = apps/api/src, `tooling` = apps/api/prisma/**/*.ts (generated client and .sql migrations excluded). Entries are keyed (via, scope, file, model, kind) and compared by site count: counts may only go down. `line` is informational and may drift. Lower bound: dynamic delegates, other receivers/aliases, runtime-built or split SQL, table spellings other than the quoted model name or snake_case, nested include/join reads of another money table, spec/test/test-double files, SQL migrations, the generated Prisma client (prisma/generated, prisma/generated-split), apps/api/scripts and every table outside payLedger are not seen; a non-SQL string that reads like SQL naming a table can be a false positive and is reported, never hidden. Regenerate with --write-baseline only to LOWER counts or to record a reviewed finding (a platform pin bump should regenerate the snapshot in the same reviewed PR; a pin move alone is a warning); never add a Marketplace-resident site: route it through the owner port or command (P12-16 PR-2..PR-5).',
    models: [...models],
    pin: { platformRef: pin?.ref ?? null, platformVersion: pin?.version ?? null },
    totals: { delegates: totals(delegates), rawSql: totals(rawSql) },
    delegates,
    rawSql,
  };
}

/** Aggregate sites into the ratchet key (via, scope, file, model, kind) -> { count, lines }. */
export function aggregate(sites, via) {
  const map = new Map();
  for (const s of sites ?? []) {
    const key = `${via}|${s.scope}|${s.file}|${s.model}|${s.kind}`;
    const e = map.get(key) ?? { via, scope: s.scope, file: s.file, model: s.model, kind: s.kind, count: 0, lines: [], ops: new Set() };
    e.count++; e.lines.push(s.line); if (s.op) e.ops.add(s.op);
    map.set(key, e);
  }
  return map;
}

/** Compare a fresh scan with the baseline across both classes. Pure. */
export function compare(baseline, scan) {
  const added = []; const raised = []; const lowered = []; const stale = [];
  const pairs = [
    { via: 'delegate', base: baseline?.delegates ?? [], cur: scan?.delegates ?? [] },
    { via: 'rawSql', base: baseline?.rawSql ?? [], cur: scan?.rawSql ?? [] },
  ];
  for (const pair of pairs) {
    const base = aggregate(pair.base, pair.via);
    const cur = aggregate(pair.cur, pair.via);
    for (const [key, e] of cur) {
      const b = base.get(key);
      const item = { key, via: pair.via, scope: e.scope, file: e.file, model: e.model, kind: e.kind, count: e.count, lines: [...e.lines].sort((x, y) => x - y), ops: [...e.ops].sort() };
      if (!b) added.push(item);
      else if (e.count > b.count) raised.push({ ...item, baseline: b.count });
      else if (e.count < b.count) lowered.push({ key, via: pair.via, scope: e.scope, file: e.file, model: e.model, kind: e.kind, was: b.count, now: e.count });
    }
    for (const [key, b] of base) if (!cur.has(key)) stale.push({ key, via: pair.via, scope: b.scope, file: b.file, model: b.model, kind: b.kind, was: b.count });
  }
  return { added, raised, lowered, stale };
}

const scopeHint = (e) => (e.scope === 'platform'
  ? 'the Pay owner engine at the pinned @kiorly/platform source grew: regenerate the snapshot in the pin-bump PR only after review'
  : e.scope === 'tooling'
    ? 'Marketplace demo tooling grew: remove the direct money-table access or route it through the owner'
    : 'a Marketplace-resident money-table access was added: route it through the owner port/command (P12-16 PR-2..PR-5); never add it to the baseline');

export function evaluate(cmp, { strict = false } = {}) {
  const tag = (e) => (e.via === 'rawSql' ? ' [rawSql]' : '');
  const label = (e) => `${e.scope}/${e.file}|${e.model}|${e.kind}`;
  const errors = [
    ...cmp.added.map((e) => `new site not in the baseline${tag(e)}: ${e.scope}/${e.file}:${e.lines.join(',')} ${e.model} ${e.kind}${e.ops?.length ? ` (${e.ops.join(',')})` : ''} x${e.count}: ${scopeHint(e)}`),
    ...cmp.raised.map((e) => `count raised${tag(e)}: ${e.scope}/${e.file} ${e.model} ${e.kind} x${e.count} (was ${e.baseline}, lines ${e.lines.join(',')}): ${scopeHint(e)}`),
  ];
  const warnings = [
    ...cmp.lowered.map((e) => `improved${tag(e)}: ${label(e)} x${e.was} -> x${e.now}: lower the baseline`),
    ...cmp.stale.map((e) => `stale baseline entry${tag(e)} (site gone): ${label(e)} was x${e.was}: remove it`),
  ];
  if (strict) errors.push(...warnings.map((w) => `strict: ${w}`));
  return { errors, warnings };
}

// ------------------------------------------------------------------ main
function parseArgs(argv) {
  const o = { baseline: DEFAULT_BASELINE, out: null, write: false, strict: false, platformDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') continue;
    else if (a === '--write-baseline') o.write = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--baseline') o.baseline = resolve(need(argv, ++i, a));
    else if (a === '--out') o.out = resolve(need(argv, ++i, a));
    else if (a === '--platform-dir') o.platformDir = resolve(need(argv, ++i, a));
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}
function need(argv, i, flag) { if (argv[i] === undefined) throw new Error(`${flag} needs a value`); return argv[i]; }

function readPin() {
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'libs.lock.json'), 'utf8'));
  return { ref: lock?.platform?.ref ?? null, version: lock?.platform?.version ?? null };
}

const fmtTotals = (t) => `${t.sites} site(s) (${t.reads} read, ${t.writes} write) in ${t.files} file(s)`;

export function main(argv = process.argv.slice(2), log = console.log, deps = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log(`usage error: ${e.message}`); return 2; }
  let scan; let pin; let models;
  try {
    models = deps.models ?? PAY_LEDGER_MODELS;
    if (!deps.scan) {
      const map = deps.map ?? JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
      const modelErrors = checkModelList(map, models);
      if (modelErrors.length) { for (const e of modelErrors) log(`FAIL: ${e}`); return 1; }
      const platformRoot = o.platformDir ?? deps.platformRoot ?? platformSrcDir();
      scan = deps.scan ?? scanAll({
        platformRoot,
        marketplaceRoot: deps.marketplaceRoot ?? join(API_ROOT, 'src'),
        toolingRoot: deps.toolingRoot ?? join(API_ROOT, 'prisma'),
        models,
      });
    } else scan = deps.scan;
    pin = deps.pin ?? readPin();
  } catch (e) { log(`input error: ${String(e?.message ?? e).slice(0, 220)}`); return 2; }
  if (!scan.delegates || !scan.rawSql) { log('input error: scan needs delegates and rawSql arrays'); return 2; }
  if (o.write) {
    const baseline = buildBaseline({ scan, models, pin });
    writeFileSync(o.baseline, `${JSON.stringify(baseline, null, 2)}\n`);
    log(`baseline written: ${fmtTotals(baseline.totals.delegates)} delegates, ${fmtTotals(baseline.totals.rawSql)} raw SQL (platform pin ${pin.ref ?? '?'} ${pin.version ?? '?'})`);
    return 0;
  }
  let baseline;
  try { baseline = JSON.parse(readFileSync(o.baseline, 'utf8')); } catch (e) { log(`input error: baseline unreadable (${String(e.message).slice(0, 120)}); create it with --write-baseline`); return 2; }
  if (baseline.schema !== SCHEMA) { log(`input error: baseline schema ${baseline.schema} is not ${SCHEMA}`); return 2; }
  const errorList = [];
  if (JSON.stringify(baseline.models) !== JSON.stringify(models)) errorList.push('baseline model list differs from the checker model list: regenerate with --write-baseline after review');
  const cmp = compare(baseline, scan);
  const { errors, warnings } = evaluate(cmp, { strict: o.strict });
  errors.unshift(...errorList);
  const pinMoved = baseline.pin?.platformRef !== pin.ref || baseline.pin?.platformVersion !== pin.version;
  if (pinMoved) warnings.push(`platform pin moved: baseline is at ${baseline.pin?.platformVersion ?? '?'} (${String(baseline.pin?.platformRef ?? '?').slice(0, 10)}), libs.lock.json is at ${pin.version ?? '?'} (${String(pin.ref ?? '?').slice(0, 10)}): the snapshot is stale, regenerate after review`);
  if (o.strict && pinMoved) errors.push(...warnings.filter((w) => w.startsWith('platform pin moved:')));
  const dT = totals(scan.delegates); const rT = totals(scan.rawSql);
  log(`pay-ledger-reach: ${fmtTotals(dT)} delegates across ${dT.models ? Object.keys(dT.models).length : 0} models; baseline ${baseline.totals?.delegates?.sites ?? '?'} (CODE-READ, lower bound)`);
  log(`  raw SQL naming a payLedger table: ${fmtTotals(rT)}; baseline ${baseline.totals?.rawSql?.sites ?? '?'}`);
  for (const scope of SCOPES) {
    const d = dT.models ? totals(scan.delegates.filter((s) => s.scope === scope)) : null;
    const r = totals(scan.rawSql.filter((s) => s.scope === scope));
    log(`  ${scope.padEnd(11)} delegates ${String(d?.sites ?? 0).padStart(3)} (${d?.reads ?? 0} read, ${d?.writes ?? 0} write) in ${d?.files ?? 0} file(s); raw SQL ${r.sites} (${r.reads} read, ${r.writes} write) in ${r.files} file(s)`);
  }
  for (const [m, v] of Object.entries(dT.models)) log(`  ${m.padEnd(22)} delegates ${String(v.sites).padStart(3)} (${v.reads} read, ${v.writes} write) in ${v.files} file(s)`);
  for (const w of warnings) log(`warning: ${w}`);
  for (const e of errors) log(`FAIL: ${e}`);
  log(errors.length ? `result: FAIL (${errors.length})` : 'result: PASS (no count above the baseline; this inventory is not a P12-16 closure criterion)');
  if (o.out) {
    writeFileSync(o.out, `${JSON.stringify({
      schema: REPORT_SCHEMA,
      labels: ['CODE-READ'],
      pin,
      totals: { delegates: dT, rawSql: rT },
      byScope: Object.fromEntries(SCOPES.map((scope) => [scope, { delegates: totals(scan.delegates.filter((s) => s.scope === scope)), rawSql: totals(scan.rawSql.filter((s) => s.scope === scope)) }])),
      errors, warnings,
    }, null, 2)}\n`);
  }
  return errors.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { process.exitCode = main(); } catch (e) { console.error(String(e?.message ?? e)); process.exitCode = 2; }
}
