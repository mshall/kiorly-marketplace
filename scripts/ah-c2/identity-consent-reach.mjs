#!/usr/bin/env node
// AH-C2 criterion 10, task T2: static reach checker and ratchet baseline for identity and consent models.
// CODE-READ only: no network, no database, no TEST, LIVE or AWS host, nothing executed from the scanned code.
//
//   node scripts/ah-c2/identity-consent-reach.mjs [--check] [--baseline <file>] [--out <report.json>] [--strict]
//   node scripts/ah-c2/identity-consent-reach.mjs --write-baseline [--baseline <file>]
//
// What it counts (three ratcheted classes, baseline schema /2):
//  1. delegates: call sites of the 30 kernel-owned identity and consent Prisma delegates (prisma|tx|db|client|trx . model . op)
//     in apps/api/src, per (file, model, kind read|write), for the MARKETPLACE, PROVIDER and UNCLASSIFIED zones.
//  2. indirect:  calls to PatientService.profileBySub(...) in the same zone code: an indirect full-row read of PatientProfile that is
//     not delegate syntax and that the delegate scan cannot see (W949 caveat 5). Ratcheted per file as a PatientProfile read.
//  3. rawSql:    string/template-literal SQL text naming the PatientProfile table (FROM|JOIN|INTO read; INSERT|UPDATE|DELETE|TRUNCATE|
//     ALTER|DROP|MERGE write) in apps/api/src zone code and in the apps/api/prisma TypeScript tooling tree (zone TOOLING, raw SQL only).
// SHARED-zone files are the kernel code itself and are only reported, never ratcheted. Spec/test files, the generated Prisma client, SQL
// migration files and everything outside apps/api/src and apps/api/prisma are not scanned.
// Ratchet: a (file, model, kind) that is absent from the baseline, or whose count is above the baseline, fails. Counts may only go down.
// Stale baseline entries (the site is gone or fewer) are reported; --strict makes them fail so the baseline must shrink with the code.
// Lower bound (honest): dynamic delegates (`prisma[name]`); receivers other than prisma|tx|db|client|trx; a profileBySub reached through
// another identifier; raw SQL built at run time or split across literals/interpolation holes; other tables; the backend-components kernel
// source; SQL migration DDL. A string literal that merely reads like SQL naming the table can be a false positive; it is reported, never hidden.
// Exit codes: 0 pass, 1 ratchet violated or baseline drift, 2 usage or input error.
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
// Reused, never copied: the zone rules (classification.json prefix rules) and the JSON loader of the boundary tooling.
import { API_ROOT, loadJson, makeZoneOf } from '../../apps/api/scripts/module-dependency-map.mjs';
import { ownerManifest } from './boot-on-owned-only-db.mjs';

export const DEFAULT_BASELINE = join(API_ROOT, 'boundaries', 'identity-consent-reach-baseline.json');
export const DEFAULT_TOOLING_ROOT = join(API_ROOT, 'prisma');
export const SCHEMA = 'ah-c2-identity-consent-reach-baseline/2';

/** The 30 identity and consent models of the C10 plan (section 3.1), all owned by PLATFORM in table-database-map.json. */
export const IDENTITY_CONSENT_MODELS = [
  'AuthSession', 'CareFamilyGrant', 'ConsentRecord', 'Dependant', 'FamilyAuthority', 'IdentityAccountClaim', 'IdentityAccountDispute',
  'IdentityChangeEvent', 'IdentityCredential', 'IdentityDispute', 'IdentityDuplicateCandidate', 'IdentityMapping', 'IdentityMergeRecord',
  'IdentityMigrationItem', 'IdentityMigrationRun', 'IdentityNotice', 'IdentityOrgUnit', 'IdentityProposal', 'IdentityRelationship',
  'IdentityReviewItem', 'NotificationPreference', 'PassportApproval', 'PassportShareEvent', 'PassportShareGrant', 'PassportTokenIssue',
  'PassportV2HubDelivery', 'PassportV2HubEvent', 'PatientProfile', 'ProviderOtp', 'WorkforceIdentity',
];
export const RATCHETED_ZONES = ['MARKETPLACE', 'PROVIDER', 'UNCLASSIFIED', 'TOOLING'];
export const INDIRECT_VIA = 'profileBySub';
export const RAW_SQL_VIA = 'rawSql';
export const RAW_SQL_TOOLING_ZONE = 'TOOLING';
export const PROFILE_MODEL = 'PatientProfile';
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

/** True when the `(` at openAt belongs to a method/function declaration body, not to a call expression. */
function looksLikeMethodDefinition(text, openAt) {
  let depth = 0; let closeAt = -1;
  for (let i = openAt; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) { closeAt = i; break; } }
  }
  if (closeAt < 0) return false;
  // `profileBySub(sub: string) {` or `profileBySub(sub: string): Promise<X> {`: a body follows the parameter list.
  return /^\s*(?::[^{;=\n]*)?\{/.test(text.slice(closeAt + 1, closeAt + 240));
}

/**
 * Indirect full-row reads through PatientService.profileBySub(...): not Prisma delegate syntax, so the delegate scan cannot see them.
 * One site per call (`profileBySub(` / `profileBySub?.(` / `profileBySub<T>(`, member or bare); declarations with a body are ignored.
 */
const PROFILE_BY_SUB_RE = /\bprofileBySub\s*(?:<[^<>\n]*>)?\s*(?:\?\.\s*)?\(/g;
export function scanIndirectText(text) {
  const clean = stripComments(text);
  const sites = [];
  for (const m of clean.matchAll(PROFILE_BY_SUB_RE)) {
    const openAt = m.index + m[0].lastIndexOf('(');
    if (looksLikeMethodDefinition(clean, openAt)) continue;
    const line = clean.slice(0, m.index).split('\n').length;
    sites.push({ model: PROFILE_MODEL, kind: 'read', via: INDIRECT_VIA, line });
  }
  return sites;
}

/**
 * Raw SQL text naming the PatientProfile table: one site per SQL keyword + table mention. Reads: FROM, JOIN, INTO. Writes: INSERT INTO,
 * UPDATE, DELETE FROM, TRUNCATE [TABLE], ALTER TABLE, DROP TABLE, MERGE INTO. Accepts a quoted, unquoted, schema-qualified and/or
 * patient_profile spelling of the table name, and refuses longer identifiers (`PatientProfileReads`, `PatientProfile_sub_key`).
 */
const RAW_SQL_WRITE_KW = /^(?:insert|delete|update|truncate|alter|drop|merge)/i;
const RAW_SQL_TABLE_REF = String.raw`(?:["\x60]?[A-Za-z_]\w*["\x60]?\s*\.\s*)?["\x60]?patient_?profile["\x60]?`;
const RAW_SQL_TABLE_RE = new RegExp(String.raw`\b(insert\s+into|delete\s+from|update|truncate(?:\s+table)?|alter\s+table|drop\s+table|merge\s+into|from|join|into)\s+(?:only\s+)?${RAW_SQL_TABLE_REF}(?![\w$])`, 'gi');
export function scanRawSqlText(text) {
  const clean = stripComments(text);
  const sites = [];
  for (const m of clean.matchAll(RAW_SQL_TABLE_RE)) {
    const kind = RAW_SQL_WRITE_KW.test(m[1].toLowerCase()) ? 'write' : 'read';
    const t = /patient_?profile/i.exec(m[0]);
    const line = clean.slice(0, m.index + (t ? t.index : 0)).split('\n').length;
    sites.push({ model: PROFILE_MODEL, kind, via: RAW_SQL_VIA, line });
  }
  return sites;
}

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'generated' && d.endsWith('prisma') ? [] : walk(p)) : [p]; });
const isSource = (f) => f.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(f);
const sortEntries = (a, b) => a.file.localeCompare(b.file) || a.model.localeCompare(b.model) || a.kind.localeCompare(b.kind) || (a.via ?? '').localeCompare(b.via ?? '');

/** Proposed verdict per entry (PROPOSAL, a reviewer may challenge it): the ownership manifests decide, nothing is invented. */
export function verdictFor(model, kind, access, { via = 'delegate', zone } = {}) {
  if (via === INDIRECT_VIA) return { verdict: 'PORT', basis: 'indirect full-row read through PatientService.profileBySub(...) (not delegate syntax): move the caller to the owner read ops (P12-11b/c); ratcheted so it cannot grow' };
  if (via === RAW_SQL_VIA && zone === RAW_SQL_TOOLING_ZONE) return { verdict: 'TOOLING', basis: 'raw SQL naming the kernel-owned PatientProfile table in apps/api/prisma TypeScript tooling (demo seed/reset), not a Marketplace request path; reviewed baseline exception, ratcheted so it cannot grow' };
  const mode = access?.[model]?.mode;
  if (kind === 'write') return { verdict: 'OWNER_COMMAND', basis: via === RAW_SQL_VIA ? 'raw SQL writes a kernel-owned table from zone code: must become an owner command (plan finding C10-2, P7 target 0)' : 'kernel table written from a zone: must become an owner command (plan finding C10-2, P7 target 0)' };
  if (via === RAW_SQL_VIA) return { verdict: 'PORT', basis: `raw SQL read of the kernel-owned table from zone code: move it to the owner API read (data-split-access.json mode ${mode ?? 'unlisted'})` };
  if (model === 'ConsentRecord') return { verdict: 'PORT', basis: 'consent decision read: owner port "effective consent" returning (granted, version), fail-closed (plan F5, C10-3)' };
  if (mode === 'READ_REPLICA') return { verdict: 'REPLICA', basis: `data-split-access.json mode READ_REPLICA (${access[model].port ?? 'port'})` };
  return { verdict: 'PORT', basis: `data-split-access.json mode ${mode ?? 'unlisted'}: owner API read` };
}

/**
 * Scan the source tree. Returns entries keyed (file, model, kind) per class with line numbers (informational) and the zone:
 * `entries` = delegate calls, `indirect` = profileBySub calls, `rawSql` = raw SQL text naming PatientProfile.
 * `shared` keeps the original delegate-only informational shape; sharedIndirect/sharedRawSql report the other two SHARED-zone counts.
 */
export function scanTree({ srcRoot = join(API_ROOT, 'src'), zoneOf, models = IDENTITY_CONSENT_MODELS, files } = {}) {
  const list = files ?? walk(srcRoot).filter(isSource);
  const per = new Map(); const perIndirect = new Map(); const perRaw = new Map();
  const shared = { read: 0, write: 0, files: new Set() };
  const sharedIndirect = { sites: 0, files: new Set() }; const sharedRawSql = { sites: 0, files: new Set() };
  const add = (map, key, base, s) => {
    const e = map.get(key) ?? { ...base, model: s.model, kind: s.kind, via: s.via, count: 0, lines: [] };
    e.count++; e.lines.push(s.line); map.set(key, e);
  };
  for (const abs of list) {
    const rel = relative(srcRoot, abs).split(sep).join('/');
    const parts = rel.split('/');
    if (parts.length === 1) continue; // top-level files (main, app module) name no module
    const module = parts[0];
    const zone = zoneOf(module);
    const text = readFileSync(abs, 'utf8');
    for (const s of scanText(text, models)) {
      if (zone === 'SHARED') { shared[s.kind]++; shared.files.add(rel); continue; }
      add(per, `${rel}|${s.model}|${s.kind}`, { file: rel, module, zone, via: 'delegate' }, s);
    }
    for (const s of scanIndirectText(text)) {
      if (zone === 'SHARED') { sharedIndirect.sites++; sharedIndirect.files.add(rel); continue; }
      add(perIndirect, `${rel}|${s.model}|${s.kind}|${s.via}`, { file: rel, module, zone }, s);
    }
    for (const s of scanRawSqlText(text)) {
      if (zone === 'SHARED') { sharedRawSql.sites++; sharedRawSql.files.add(rel); continue; }
      add(perRaw, `${rel}|${s.model}|${s.kind}|${s.via}`, { file: rel, module, zone }, s);
    }
  }
  const entries = [...per.values()].sort(sortEntries);
  const indirect = [...perIndirect.values()].sort(sortEntries);
  const rawSql = [...perRaw.values()].sort(sortEntries);
  for (const e of [...entries, ...indirect, ...rawSql]) e.lines.sort((a, b) => a - b);
  return {
    entries, indirect, rawSql,
    shared: { read: shared.read, write: shared.write, files: shared.files.size },
    sharedIndirect: { sites: sharedIndirect.sites, files: sharedIndirect.files.size },
    sharedRawSql: { sites: sharedRawSql.sites, files: sharedRawSql.files.size },
  };
}

/**
 * Raw-SQL-only scan of the TypeScript tooling tree under apps/api/prisma (zone TOOLING). No delegate or indirect entries are produced
 * here: the tooling files are not a Marketplace request path and the delegate ratchet keeps its apps/api/src scope.
 */
export function scanTooling({ root = DEFAULT_TOOLING_ROOT, prefix = 'prisma', zone = RAW_SQL_TOOLING_ZONE, files } = {}) {
  const list = files ?? walk(root).filter(isSource);
  const per = new Map();
  for (const abs of list) {
    const rel = `${prefix}/${relative(root, abs).split(sep).join('/')}`;
    for (const s of scanRawSqlText(readFileSync(abs, 'utf8'))) {
      const key = `${rel}|${s.model}|${s.kind}|${s.via}`;
      const e = per.get(key) ?? { file: rel, module: prefix, zone, model: s.model, kind: s.kind, via: s.via, count: 0, lines: [] };
      e.count++; e.lines.push(s.line); per.set(key, e);
    }
  }
  const entries = [...per.values()].sort(sortEntries);
  for (const e of entries) e.lines.sort((a, b) => a - b);
  return entries;
}

/** Real scan: apps/api/src (three classes) plus apps/api/prisma TypeScript tooling (raw SQL only; pass toolingRoot: null to skip). */
export function scanRepo({ zoneOf, srcRoot, toolingRoot } = {}) {
  const src = scanTree({ zoneOf, ...(srcRoot ? { srcRoot } : {}) });
  if (toolingRoot === null) return src;
  const tooling = scanTooling({ ...(toolingRoot ? { root: toolingRoot } : {}) });
  return { ...src, rawSql: [...src.rawSql, ...tooling].sort(sortEntries) };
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

/** Flat totals for a non-delegate class (indirect, rawSql): total sites, write sites, files. */
export function classTotals(entries) {
  let sites = 0; let writes = 0; const files = new Set();
  for (const e of entries) { sites += e.count; if (e.kind === 'write') writes += e.count; files.add(e.file); }
  return { sites, writes, files: files.size };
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
  const notesOf = (entries) => new Map((entries ?? []).filter((e) => e.note).map((e) => [entryKey(e), e.note]));
  const prevDelegate = notesOf(previous?.entries);
  const prevIndirect = notesOf(previous?.indirect?.entries);
  const prevRawSql = notesOf(previous?.rawSql?.entries);
  const decorate = (e, noteMap) => {
    const via = e.via ?? 'delegate';
    const v = verdictFor(e.model, e.kind, access, { via, zone: e.zone });
    return { file: e.file, module: e.module, zone: e.zone, model: e.model, kind: e.kind, via, count: e.count, lines: e.lines, verdict: v.verdict, verdictBasis: v.basis, ...(noteMap.has(entryKey(e)) ? { note: noteMap.get(entryKey(e)) } : {}) };
  };
  const entries = scan.entries.map((e) => decorate(e, prevDelegate));
  const indirect = (scan.indirect ?? []).map((e) => decorate(e, prevIndirect));
  const rawSql = (scan.rawSql ?? []).map((e) => decorate(e, prevRawSql));
  return {
    schema: SCHEMA,
    label: 'CODE-READ',
    doc: 'Ratchet baseline of kernel-owned identity and consent model reach from zone code (AH-C2 T2, plan P7). Three classes: `entries` = direct Prisma delegate sites per (file, model, kind); `indirect` = full-row reads through PatientService.profileBySub(...) call syntax; `rawSql` = string/template-literal SQL text naming the PatientProfile table (FROM/JOIN/INTO read; INSERT/UPDATE/DELETE/TRUNCATE/ALTER/DROP/MERGE write) in apps/api/src and in the apps/api/prisma TypeScript tooling tree (zone TOOLING; file paths there are prefixed `prisma/`). Counts may only go down; `lines` are informational and may drift. Verdicts are PROPOSALS. Lower bound: dynamic delegates, other receivers/aliases, a profileBySub reached through another identifier, runtime-built or split raw SQL, other table names, SQL migration DDL and the backend-components kernel source are not seen. Regenerate with `node scripts/ah-c2/identity-consent-reach.mjs --write-baseline` only to LOWER counts or to classify a reviewed exception; never to admit a new site.',
    models: [...IDENTITY_CONSENT_MODELS],
    zonesRatcheted: RATCHETED_ZONES,
    totals: totals(scan.entries),
    sharedZoneInformational: scan.shared,
    sharedZoneIndirectInformational: scan.sharedIndirect ?? { sites: 0, files: 0 },
    sharedZoneRawSqlInformational: scan.sharedRawSql ?? { sites: 0, files: 0 },
    entries,
    indirect: {
      doc: 'Indirect full-row reads of PatientProfile through PatientService.profileBySub(...) call syntax (W949 caveat 5); not Prisma delegate calls. Counts may only go down.',
      totals: classTotals(indirect),
      entries: indirect,
    },
    rawSql: {
      doc: 'Raw SQL text naming the PatientProfile table in string/template literals: FROM|JOIN|INTO read; INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|MERGE write. Source-zone entries plus the apps/api/prisma TypeScript tooling entries (zone TOOLING) are ratcheted. SQL migrations, generated code, runtime-built or split SQL and tables other than PatientProfile are not seen.',
      totals: classTotals(rawSql),
      entries: rawSql,
    },
  };
}

/** Compare a fresh scan with the baseline across all three classes. Pure. */
export function compare(baseline, scan) {
  const added = []; const raised = []; const lowered = []; const stale = [];
  const pairs = [
    { via: 'delegate', base: baseline?.entries ?? [], cur: scan?.entries ?? [] },
    { via: INDIRECT_VIA, base: baseline?.indirect?.entries ?? [], cur: scan?.indirect ?? [] },
    { via: RAW_SQL_VIA, base: baseline?.rawSql?.entries ?? [], cur: scan?.rawSql ?? [] },
  ];
  for (const pair of pairs) {
    const keyOf = (e) => `${pair.via}|${e.file}|${e.model}|${e.kind}`;
    const base = new Map(pair.base.map((e) => [keyOf(e), e]));
    const cur = new Map(pair.cur.map((e) => [keyOf(e), e]));
    for (const [k, e] of cur) {
      const b = base.get(k);
      const item = { ...e, via: e.via ?? pair.via, key: k };
      if (!b) added.push(item);
      else if (e.count > b.count) raised.push({ ...item, baseline: b.count });
      else if (e.count < b.count) lowered.push({ key: k, via: item.via, file: e.file, model: e.model, kind: e.kind, was: b.count, now: e.count });
    }
    for (const [k, b] of base) if (!cur.has(k)) stale.push({ key: k, via: pair.via, file: b.file, model: b.model, kind: b.kind, was: b.count });
  }
  return { added, raised, lowered, stale };
}

export function evaluate(cmp, { strict = false } = {}) {
  const tag = (e) => (e.via && e.via !== 'delegate' ? ` [${e.via}]` : '');
  const label = (e) => `${e.file}|${e.model}|${e.kind}`;
  const errors = [
    ...cmp.added.map((e) => `new call site not in the baseline${tag(e)}: ${e.file}:${(e.lines ?? []).join(',')} ${e.model} ${e.kind} x${e.count} (route it through the owner port or an owner command; never add it to the baseline)`),
    ...cmp.raised.map((e) => `count raised${tag(e)}: ${e.file} ${e.model} ${e.kind} ${e.baseline} -> ${e.count} (lines ${(e.lines ?? []).join(',')})`),
  ];
  const warnings = [
    ...cmp.lowered.map((e) => `improved${tag(e)}: ${label(e)} ${e.was} -> ${e.now}: lower the baseline`),
    ...cmp.stale.map((e) => `stale baseline entry${tag(e)} (site gone): ${label(e)} was ${e.was}: remove it`),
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
    if (!deps.scan) {
      const zoneOf = makeZoneOf(classification);
      if (deps.srcRoot) {
        // Test fixture: scan only the given source root; scan its tooling root only when one is supplied explicitly.
        const src = scanTree({ zoneOf, srcRoot: deps.srcRoot });
        scan = deps.toolingRoot ? { ...src, rawSql: [...src.rawSql, ...scanTooling({ root: deps.toolingRoot })].sort(sortEntries) } : src;
      } else {
        scan = scanRepo({ zoneOf, ...(Object.hasOwn(deps, 'toolingRoot') ? { toolingRoot: deps.toolingRoot } : {}) });
      }
    } else scan = deps.scan;
  } catch (e) { log(`input error: ${String(e.message).slice(0, 200)}`); return 2; }
  if (o.write) {
    const previous = existsSync(o.baseline) ? JSON.parse(readFileSync(o.baseline, 'utf8')) : null;
    writeFileSync(o.baseline, `${JSON.stringify(buildBaseline({ scan, access, previous }), null, 2)}\n`);
    log(`baseline written: ${scan.entries.length} delegate entries (${totals(scan.entries).sites} call sites), ${(scan.indirect ?? []).length} indirect entries (${classTotals(scan.indirect ?? []).sites} sites), ${(scan.rawSql ?? []).length} raw SQL entries (${classTotals(scan.rawSql ?? []).sites} sites)`);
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
  const indT = classTotals(scan.indirect ?? []); const rawT = classTotals(scan.rawSql ?? []);
  log(`identity-consent-reach: ${t.sites} delegate call sites (${t.writes} writes) of ${Object.keys(t.models).length} models in ${t.files} files; baseline ${baseline.totals?.sites ?? '?'} (CODE-READ, lower bound)`);
  log(`  indirect profileBySub call sites: ${indT.sites} read(s) in ${indT.files} file(s); baseline ${baseline.indirect?.totals?.sites ?? 0}`);
  log(`  raw SQL text naming PatientProfile: ${rawT.sites} site(s), ${rawT.writes} write(s) in ${rawT.files} file(s); baseline ${baseline.rawSql?.totals?.sites ?? 0}`);
  log(`shared-zone (informational, not ratcheted): ${scan.shared.read} reads, ${scan.shared.write} writes in ${scan.shared.files} files; indirect ${scan.sharedIndirect?.sites ?? 0} site(s), raw SQL ${scan.sharedRawSql?.sites ?? 0} site(s)`);
  for (const [m, v] of Object.entries(t.models)) log(`  ${m.padEnd(24)} ${String(v.sites).padStart(3)} sites (${v.read} read, ${v.write} write) in ${v.files} files`);
  for (const w of warnings) log(`warning: ${w}`);
  for (const e of errors) log(`FAIL: ${e}`);
  log(errors.length ? `result: FAIL (${errors.length})` : 'result: PASS (no site beyond the baseline; criterion 10 is NOT MET, the target is 0)');
  if (o.out) writeFileSync(o.out, `${JSON.stringify({ schema: 'ah-c2-identity-consent-reach-report/1', labels: ['CODE-READ'], totals: t, indirect: indT, rawSql: rawT, shared: scan.shared, errors, warnings }, null, 2)}\n`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { process.exitCode = main(); } catch (e) { console.error(String(e.message ?? e)); process.exitCode = 2; }
}
