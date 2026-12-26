#!/usr/bin/env node
// AH-C2 criterion 10, task T2: static reach checker and ratchet baseline for identity and consent models.
// CODE-READ only: no network, no database, no TEST, LIVE or AWS host, nothing executed from the scanned code.
//
//   node scripts/ah-c2/identity-consent-reach.mjs [--check] [--baseline <file>] [--out <report.json>] [--strict]
//   node scripts/ah-c2/identity-consent-reach.mjs --write-baseline [--baseline <file>]
//
// What it counts: call sites of the 30 kernel-owned identity and consent Prisma delegates (prisma|tx|db|client|trx . model . op)
// in apps/api/src, per (file, model, kind read|write), for the MARKETPLACE, PROVIDER and UNCLASSIFIED zones. SHARED-zone files are the kernel code
// itself and are only reported, never ratcheted. Spec/test files and the generated Prisma client are not scanned.
// Ratchet: a (file, model, kind) that is absent from the baseline, or whose count is above the baseline, fails. Counts may only go down.
// Stale baseline entries (the site is gone or fewer) are reported; --strict makes them fail so the baseline must shrink with the code.
// Lower bound (honest): dynamic delegates (`prisma[name]`), other receivers and raw SQL naming a table are not seen.
// Exit codes: 0 pass, 1 ratchet violated or baseline drift, 2 usage or input error.
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
// Reused, never copied: the zone rules (classification.json prefix rules) and the JSON loader of the boundary tooling.
import { API_ROOT, loadJson, makeZoneOf } from '../../apps/api/scripts/module-dependency-map.mjs';
import { ownerManifest } from './boot-on-owned-only-db.mjs';

export const DEFAULT_BASELINE = join(API_ROOT, 'boundaries', 'identity-consent-reach-baseline.json');
export const SCHEMA = 'ah-c2-identity-consent-reach-baseline/1';

/** The 30 identity and consent models of the C10 plan (section 3.1), all owned by PLATFORM in table-database-map.json. */
export const IDENTITY_CONSENT_MODELS = [
  'AuthSession', 'CareFamilyGrant', 'ConsentRecord', 'Dependant', 'FamilyAuthority', 'IdentityAccountClaim', 'IdentityAccountDispute',
  'IdentityChangeEvent', 'IdentityCredential', 'IdentityDispute', 'IdentityDuplicateCandidate', 'IdentityMapping', 'IdentityMergeRecord',
  'IdentityMigrationItem', 'IdentityMigrationRun', 'IdentityNotice', 'IdentityOrgUnit', 'IdentityProposal', 'IdentityRelationship',
  'IdentityReviewItem', 'NotificationPreference', 'PassportApproval', 'PassportShareEvent', 'PassportShareGrant', 'PassportTokenIssue',
  'PassportV2HubDelivery', 'PassportV2HubEvent', 'PatientProfile', 'ProviderOtp', 'WorkforceIdentity',
];
export const RATCHETED_ZONES = ['MARKETPLACE', 'PROVIDER', 'UNCLASSIFIED'];
const READ_OPS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy']);
const WRITE_OPS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);
const OPS = [...READ_OPS, ...WRITE_OPS].join('|');
export const opKind = (op) => (READ_OPS.has(op) ? 'read' : WRITE_OPS.has(op) ? 'write' : null);
const lcFirst = (m) => m[0].toLowerCase() + m.slice(1);

// ------------------------------------------------------------------ scanning
/** Blank out comments, keeping every newline so line numbers stay exact. */
export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre) => (pre !== undefined ? pre : '') + m.slice((pre ?? '').length).replace(/[^\n]/g, ' '));
}

/** Call sites in one file: [{ model, op, kind, line }]. */
export function scanText(text, models = IDENTITY_CONSENT_MODELS) {
  const delegate = new Map(models.map((m) => [lcFirst(m), m]));
  const clean = stripComments(text);
  const re = new RegExp(`\\b(?:prisma|tx|db|client|trx)(?:\\s+as\\s+\\w+)?\\)?\\s*\\??\\.\\s*(\\w+)\\s*\\??\\.\\s*(${OPS})\\b`, 'g');
  const sites = [];
  for (const m of clean.matchAll(re)) {
    const model = delegate.get(m[1]);
    if (!model) continue;
    const line = clean.slice(0, m.index + m[0].lastIndexOf(m[1], m[0].length - m[2].length - 1)).split('\n').length;
    sites.push({ model, op: m[2], kind: opKind(m[2]), line });
  }
  return sites;
}

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'generated' && d.endsWith('prisma') ? [] : walk(p)) : [p]; });
const isSource = (f) => f.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(f);

/** Proposed verdict per entry (PROPOSAL, a reviewer may challenge it): the ownership manifests decide, nothing is invented. */
export function verdictFor(model, kind, access) {
  const mode = access?.[model]?.mode;
  if (kind === 'write') return { verdict: 'OWNER_COMMAND', basis: 'kernel table written from a zone: must become an owner command (plan finding C10-2, P7 target 0)' };
  if (model === 'ConsentRecord') return { verdict: 'PORT', basis: 'consent decision read: owner port "effective consent" returning (granted, version), fail-closed (plan F5, C10-3)' };
  if (mode === 'READ_REPLICA') return { verdict: 'REPLICA', basis: `data-split-access.json mode READ_REPLICA (${access[model].port ?? 'port'})` };
  return { verdict: 'PORT', basis: `data-split-access.json mode ${mode ?? 'unlisted'}: owner API read` };
}

/** Scan the source tree. Returns entries keyed (file, model, kind) with the line numbers (informational) and the zone. */
export function scanTree({ srcRoot = join(API_ROOT, 'src'), zoneOf, models = IDENTITY_CONSENT_MODELS, files } = {}) {
  const list = files ?? walk(srcRoot).filter(isSource);
  const per = new Map(); const shared = { read: 0, write: 0, files: new Set() };
  for (const abs of list) {
    const rel = relative(srcRoot, abs).split(sep).join('/');
    const parts = rel.split('/');
    if (parts.length === 1) continue; // top-level files (main, app module) name no module
    const module = parts[0];
    const zone = zoneOf(module);
    const sites = scanText(readFileSync(abs, 'utf8'), models);
    for (const s of sites) {
      if (zone === 'SHARED') { shared[s.kind]++; shared.files.add(rel); continue; }
      const key = `${rel}|${s.model}|${s.kind}`;
      const e = per.get(key) ?? { file: rel, module, zone, model: s.model, kind: s.kind, count: 0, lines: [] };
      e.count++; e.lines.push(s.line); per.set(key, e);
    }
  }
  const entries = [...per.values()].sort((a, b) => a.file.localeCompare(b.file) || a.model.localeCompare(b.model) || a.kind.localeCompare(b.kind));
  for (const e of entries) e.lines.sort((a, b) => a - b);
  return { entries, shared: { read: shared.read, write: shared.write, files: shared.files.size } };
}

export const entryKey = (e) => `${e.file}|${e.model}|${e.kind}`;

/** Totals per model and kind over the ratcheted zones; lets a reviewer compare with the plan table at a glance. */
export function totals(entries) {
  const byModel = {}; let sites = 0; let writes = 0; const files = new Set();
  for (const e of entries) {
    const m = (byModel[e.model] ??= { read: 0, write: 0, files: new Set() });
    m[e.kind] += e.count; m.files.add(e.file); sites += e.count; if (e.kind === 'write') writes += e.count; files.add(e.file);
  }
  const models = Object.fromEntries(Object.entries(byModel).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, { sites: v.read + v.write, read: v.read, write: v.write, files: v.files.size }]));
  return { sites, writes, files: files.size, models };
}

// ------------------------------------------------------------------ baseline
/** Validate the model list against the owner manifest: every listed model must exist and be owned outside the Marketplace database. */
export function checkModelList(map, models = IDENTITY_CONSENT_MODELS) {
  const { nonOwned } = ownerManifest(map);
  const errors = [];
  for (const m of models) if (!(m in nonOwned)) errors.push(`model ${m} is not a non-owned (kernel or provider) model in table-database-map.json: the identity list drifted`);
  return errors;
}

export function buildBaseline({ scan, access, previous }) {
  const notes = new Map((previous?.entries ?? []).filter((e) => e.note).map((e) => [entryKey(e), e.note]));
  const entries = scan.entries.map((e) => {
    const v = verdictFor(e.model, e.kind, access);
    return { file: e.file, module: e.module, zone: e.zone, model: e.model, kind: e.kind, count: e.count, lines: e.lines, verdict: v.verdict, verdictBasis: v.basis, ...(notes.has(entryKey(e)) ? { note: notes.get(entryKey(e)) } : {}) };
  });
  return {
    schema: SCHEMA,
    label: 'CODE-READ',
    doc: 'Ratchet baseline of direct Prisma delegate use of kernel identity and consent models from zone code (plan P7). Counts per (file, model, kind) may only go down; `lines` are informational and may drift. Verdicts are PROPOSALS. Lower bound: dynamic delegates, other receivers and raw SQL are not seen. Regenerate with `node scripts/ah-c2/identity-consent-reach.mjs --write-baseline` only to LOWER counts or to classify a reviewed exception; never to admit a new site.',
    models: [...IDENTITY_CONSENT_MODELS],
    zonesRatcheted: RATCHETED_ZONES,
    totals: totals(scan.entries),
    sharedZoneInformational: scan.shared,
    entries,
  };
}

/** Compare a fresh scan with the baseline. Pure. */
export function compare(baseline, scan) {
  const base = new Map((baseline.entries ?? []).map((e) => [entryKey(e), e]));
  const cur = new Map(scan.entries.map((e) => [entryKey(e), e]));
  const added = []; const raised = []; const stale = []; const lowered = [];
  for (const [k, e] of cur) {
    const b = base.get(k);
    if (!b) added.push({ ...e, key: k });
    else if (e.count > b.count) raised.push({ ...e, key: k, baseline: b.count });
    else if (e.count < b.count) lowered.push({ key: k, was: b.count, now: e.count });
  }
  for (const [k, b] of base) if (!cur.has(k)) stale.push({ key: k, was: b.count });
  return { added, raised, lowered, stale };
}

export function evaluate(cmp, { strict = false } = {}) {
  const errors = [
    ...cmp.added.map((e) => `new call site not in the baseline: ${e.file}:${e.lines.join(',')} ${e.model} ${e.kind} x${e.count} (route it through the owner port or an owner command; never add it to the baseline)`),
    ...cmp.raised.map((e) => `count raised: ${e.file} ${e.model} ${e.kind} ${e.baseline} -> ${e.count} (lines ${e.lines.join(',')})`),
  ];
  const warnings = [
    ...cmp.lowered.map((e) => `improved: ${e.key} ${e.was} -> ${e.now}: lower the baseline`),
    ...cmp.stale.map((e) => `stale baseline entry (site gone): ${e.key} was ${e.was}: remove it`),
  ];
  if (strict) errors.push(...warnings.map((w) => `strict: ${w}`));
  return { errors, warnings };
}

// ------------------------------------------------------------------ main
function parseArgs(argv) {
  const o = { baseline: DEFAULT_BASELINE, out: null, write: false, strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') continue;
    else if (a === '--write-baseline') o.write = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--baseline') o.baseline = resolve(argv[++i]);
    else if (a === '--out') o.out = resolve(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

export function main(argv = process.argv.slice(2), log = console.log, deps = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log(`usage error: ${e.message}`); return 2; }
  let map; let classification; let access; let scan;
  try {
    map = deps.map ?? loadJson('table-database-map.json');
    classification = deps.classification ?? loadJson('classification.json');
    access = deps.access ?? loadJson('data-split-access.json').cross;
    const modelErrors = checkModelList(map);
    if (modelErrors.length) { for (const e of modelErrors) log(`FAIL: ${e}`); return 1; }
    scan = deps.scan ?? scanTree({ zoneOf: makeZoneOf(classification), ...(deps.srcRoot ? { srcRoot: deps.srcRoot } : {}) });
  } catch (e) { log(`input error: ${String(e.message).slice(0, 200)}`); return 2; }
  if (o.write) {
    const previous = existsSync(o.baseline) ? JSON.parse(readFileSync(o.baseline, 'utf8')) : null;
    writeFileSync(o.baseline, `${JSON.stringify(buildBaseline({ scan, access, previous }), null, 2)}\n`);
    log(`baseline written: ${scan.entries.length} entries, ${totals(scan.entries).sites} call sites`);
    return 0;
  }
  let baseline;
  try { baseline = JSON.parse(readFileSync(o.baseline, 'utf8')); } catch (e) { log(`input error: baseline unreadable (${String(e.message).slice(0, 120)}); create it with --write-baseline`); return 2; }
  if (baseline.schema !== SCHEMA) { log(`input error: baseline schema ${baseline.schema} is not ${SCHEMA}`); return 2; }
  const modelDrift = JSON.stringify(baseline.models) !== JSON.stringify(IDENTITY_CONSENT_MODELS);
  const cmp = compare(baseline, scan);
  const { errors, warnings } = evaluate(cmp, { strict: o.strict });
  if (modelDrift) errors.push('baseline model list differs from the checker model list: regenerate with --write-baseline after review');
  const t = totals(scan.entries);
  log(`identity-consent-reach: ${t.sites} call sites (${t.writes} writes) of ${Object.keys(t.models).length} models in ${t.files} files; baseline ${baseline.totals?.sites ?? '?'} (CODE-READ, lower bound)`);
  log(`shared-zone (informational, not ratcheted): ${scan.shared.read} reads, ${scan.shared.write} writes in ${scan.shared.files} files`);
  for (const [m, v] of Object.entries(t.models)) log(`  ${m.padEnd(24)} ${String(v.sites).padStart(3)} sites (${v.read} read, ${v.write} write) in ${v.files} files`);
  for (const w of warnings) log(`warning: ${w}`);
  for (const e of errors) log(`FAIL: ${e}`);
  log(errors.length ? `result: FAIL (${errors.length})` : 'result: PASS (no site beyond the baseline; criterion 10 is NOT MET, the target is 0)');
  if (o.out) writeFileSync(o.out, `${JSON.stringify({ schema: 'ah-c2-identity-consent-reach-report/1', labels: ['CODE-READ'], totals: t, shared: scan.shared, errors, warnings }, null, 2)}\n`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { process.exitCode = main(); } catch (e) { console.error(String(e.message ?? e)); process.exitCode = 2; }
}
