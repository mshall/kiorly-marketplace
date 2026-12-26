// Data-split library (Docs/DATA_SEPARATION_PLAN.md): table-to-database placement, cross-database access analysis,
// derived per-database Prisma schemas. Pure static analysis, no database connection, no runtime effect.
// Used by scripts/data-split.mjs (CLI) and src/data-split/data-split.unit.spec.ts.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PACKAGE_ONLY_DIRS, platformSrcFiles } from '../../../scripts/platform-src.mjs';
import { API_ROOT, loadJson, makeZoneOf, scan, violations } from './module-dependency-map.mjs';

export const DBS = ['MARKETPLACE', 'PROVIDER', 'PLATFORM'];
const ZONE_TO_DB = { MARKETPLACE: 'MARKETPLACE', PROVIDER: 'PROVIDER', SHARED: 'PLATFORM' };
const READ_OPS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy']);
const ALL_OPS = 'findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy';
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

// ---------------------------------------------------------------- schema parsing
/** Split a Prisma schema into blocks, keeping the comment lines directly above each block. */
export function parseSchema(text) {
  const lines = text.split('\n');
  const blocks = [];
  let pending = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^(generator|datasource|model|enum|type|view)\s+(\w+)\s*\{/);
    if (m) {
      const body = [];
      let j = i + 1;
      while (j < lines.length && !/^\}/.test(lines[j])) body.push(lines[j++]);
      blocks.push({ kind: m[1], name: m[2], comments: pending, body });
      pending = [];
      i = j;
    } else if (/^\s*\/\//.test(line)) pending.push(line);
    else if (line.trim() === '') pending = [];
  }
  return blocks;
}

/** Fields of a model block: { name, type, list, optional, attrs, relation: { fields: string[] } | null }. */
export function parseFields(block) {
  const out = [];
  for (const l of block.body) {
    const t = l.trim();
    if (!t || t.startsWith('//') || t.startsWith('@@')) continue;
    const m = t.match(/^(\w+)\s+(\w+)(\[\])?(\?)?(\s.*)?$/);
    if (!m) continue;
    const attrs = m[5] ?? '';
    const rel = attrs.match(/@relation\(([^)]*)\)/);
    const fieldsM = rel?.[1].match(/fields:\s*\[([^\]]*)\]/);
    out.push({ name: m[1], type: m[2], list: !!m[3], optional: !!m[4], attrs, relation: rel ? { fields: fieldsM ? fieldsM[1].split(',').map((s) => s.trim()) : [], references: rel[1].match(/references:\s*\[([^\]]*)\]/)?.[1].split(',').map((s) => s.trim()) ?? [] } : null });
  }
  return out;
}

export function loadSchema() {
  const text = readFileSync(join(API_ROOT, 'prisma', 'schema.prisma'), 'utf8');
  const blocks = parseSchema(text);
  const models = blocks.filter((b) => b.kind === 'model');
  return { text, blocks, models, byName: new Map(models.map((b) => [b.name, b])) };
}

// ---------------------------------------------------------------- access scan (read/write, transactions, raw SQL)
export function collectAccess(modelNames) {
  const src = join(API_ROOT, 'src');
  const delegate = new Map(modelNames.map((m) => [m[0].toLowerCase() + m.slice(1), m]));
  const names = new Set(modelNames);
  const access = []; // { module, file, model, read, write }
  const files = []; // { module, file, models:Set, tx:boolean, raw:Set }
  const re = new RegExp(`\\b(?:prisma|tx|db|client|trx)\\.(\\w+)\\.(${ALL_OPS})\\b`, 'g');
  // the SHARED zone ships in @kiorly/platform: scanned together with apps/api/src under the same relative paths
  const own = walk(src).filter((x) => x.endsWith('.ts') && !x.endsWith('.spec.ts') && !x.endsWith('.d.ts')).map((f) => ({ rel: relative(src, f), abs: f }));
  const have = new Set(own.map((x) => x.rel));
  const pkg = platformSrcFiles().filter((x) => x.rel.endsWith('.ts') && !x.rel.endsWith('.spec.ts') && !x.rel.endsWith('.d.ts') && !PACKAGE_ONLY_DIRS.some((d) => x.rel.startsWith(d)) && !have.has(x.rel)).map((x) => ({ rel: x.rel.split('/').join(sep), abs: x.abs }));
  for (const { rel, abs: f } of [...own, ...pkg]) {
    const parts = rel.split(sep);
    if (parts.length === 1 || parts[0] === 'prisma') continue;
    const text = readFileSync(f, 'utf8');
    const per = new Map();
    for (const m of text.matchAll(re)) {
      const model = delegate.get(m[1]);
      if (!model) continue;
      const e = per.get(model) ?? { read: 0, write: 0 };
      if (READ_OPS.has(m[2])) e.read++; else e.write++;
      per.set(model, e);
    }
    const raw = new Set();
    if (/\$queryRaw|\$executeRaw|queryRawUnsafe|executeRawUnsafe/.test(text)) for (const m of text.matchAll(/"(\w+)"/g)) if (names.has(m[1])) raw.add(m[1]);
    const file = rel.split(sep).join('/');
    for (const [model, e] of per) access.push({ module: parts[0], file, model, read: e.read, write: e.write });
    if (per.size || raw.size) files.push({ module: parts[0], file, models: new Set(per.keys()), tx: /\$transaction/.test(text), raw });
  }
  return { access, files };
}

// ---------------------------------------------------------------- placement
export function buildPlacement() {
  const sc = scan();
  const classification = loadJson('classification.json');
  const ownership = loadJson('table-ownership.json');
  const cfg = loadJson('data-split.json');
  const { ownerOf } = violations(sc, classification, ownership);
  const zoneOf = makeZoneOf(classification);
  const kernel = new Set(cfg.replicatedKernel.models);
  const models = {};
  for (const name of sc.models) {
    const zone = ownerOf(name);
    const declared = !!ownership.decisions?.[name];
    const ov = cfg.overrides[name];
    let db = ZONE_TO_DB[zone];
    let basis = declared ? 'declared' : 'inferred';
    if (ov) { db = ov.db; basis = 'override'; }
    if (kernel.has(name)) { db = 'ALL'; basis = 'replicated-kernel'; }
    models[name] = { db, zone, basis };
  }
  return { sc, cfg, zoneOf, models, kernel, ownership, classification };
}

/** Per-model access profile by database and the proposed way the other databases reach it. */
export function analyseCrossAccess(p) {
  const { sc, cfg, zoneOf, models, kernel } = p;
  const { access, files } = collectAccess(sc.models);
  const dbOfModule = (m) => ZONE_TO_DB[zoneOf(m)] ?? 'PLATFORM';
  const bySource = {}; // model -> db -> { modules:Set, files:Set, read, write }
  for (const a of access) {
    const d = dbOfModule(a.module);
    const e = ((bySource[a.model] ??= {})[d] ??= { modules: new Set(), files: new Set(), read: 0, write: 0 });
    e.modules.add(a.module); e.files.add(a.file); e.read += a.read; e.write += a.write;
    (e.weight ??= {})[a.module] = (e.weight[a.module] ?? 0) + a.read + a.write;
  }
  const zonesByModel = {};
  for (const a of access) (zonesByModel[a.model] ??= new Set()).add(zoneOf(a.module));
  const eventAppend = new Set(cfg.eventAppend.models);
  const cross = {};
  for (const [model, info] of Object.entries(models)) {
    if (kernel.has(model)) continue;
    const prof = bySource[model] ?? {};
    const foreign = Object.entries(prof).filter(([d]) => d !== info.db);
    if (!foreign.length) continue;
    const ownerProf = prof[info.db];
    const ownerModules = ownerProf ? Object.entries(ownerProf.weight).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([m]) => m) : [];
    const mapped = ownerModules.find((m) => cfg.ports[m]);
    const lead = mapped ?? ownerModules[0];
    let portName = cfg.resolutions[model]?.port ?? (mapped ? cfg.ports[mapped] : lead ? `${lead.split('-').map((s) => s[0].toUpperCase() + s.slice(1)).join('')}Port` : 'OwnerPort');
    const writes = foreign.reduce((n, [, e]) => n + e.write, 0);
    let mode = writes === 0 ? 'READ_REPLICA' : eventAppend.has(model) ? 'EVENT_APPEND' : 'OWNER_API';
    let note = '';
    const hand = cfg.resolutions[model];
    if (hand) { mode = hand.mode; note = hand.note ?? ''; }
    cross[model] = {
      owner: info.db,
      ownerModules,
      port: portName,
      mode,
      replica: mode === 'READ_REPLICA' || /replica/i.test(note) ? `ReplicaRecord:${model}` : undefined,
      note: note || undefined,
      foreign: Object.fromEntries(foreign.map(([d, e]) => [d, { modules: [...e.modules].sort(), files: e.files.size, reads: e.read, writes: e.write }]).sort(([a], [b]) => a.localeCompare(b))),
      touchedByBothZones: !!(zonesByModel[model]?.has('MARKETPLACE') && zonesByModel[model]?.has('PROVIDER')),
    };
  }
  // transaction and raw-SQL hazards: one file mixing databases (kernel tables excluded, each database has its own copy)
  const dbOfModel = (m) => (kernel.has(m) ? null : models[m]?.db);
  const txHazards = []; const rawHazards = []; let mixedFiles = 0;
  for (const f of files) {
    const dbs = new Set([...f.models].map(dbOfModel).filter(Boolean));
    if (dbs.size > 1) { mixedFiles++; if (f.tx) txHazards.push({ file: f.file, dbs: [...dbs].sort(), models: [...f.models].filter((m) => dbOfModel(m)).sort() }); }
    const rawDbs = new Set([...f.raw].map(dbOfModel).filter(Boolean));
    if (f.raw.size && (rawDbs.size > 1 || [...rawDbs].some((d) => d !== dbOfModule(f.module)))) rawHazards.push({ file: f.file, dbs: [...rawDbs].sort(), models: [...f.raw].sort() });
  }
  const bothZones = Object.entries(zonesByModel).filter(([, z]) => z.has('MARKETPLACE') && z.has('PROVIDER')).map(([m]) => m).sort();
  return { cross, txHazards: txHazards.sort((a, b) => a.file.localeCompare(b.file)), rawHazards: rawHazards.sort((a, b) => a.file.localeCompare(b.file)), mixedFiles, bothZones };
}

// ---------------------------------------------------------------- relations
/** Every relation field whose target model sits in another database (a cross-database FK or back-relation). */
export function crossDbRelations(schema, models, kernel) {
  const out = [];
  const dbOf = (m) => models[m]?.db;
  for (const b of schema.models) {
    for (const f of parseFields(b)) {
      const target = schema.byName.get(f.type);
      if (!target) continue; // scalar
      const a = dbOf(b.name), t = dbOf(f.type);
      if (kernel.has(b.name) || kernel.has(f.type)) continue; // kernel tables exist in every database
      if (a !== t) out.push({ model: b.name, field: f.name, target: f.type, from: a, to: t, fk: !!f.relation?.fields.length, fkColumns: f.relation?.fields ?? [] });
    }
  }
  return out;
}

// ---------------------------------------------------------------- derived schemas
export function splitHeader(db) {
  const dir = db.toLowerCase();
  return `// DERIVED FILE: do not edit. Generated by scripts/data-split.mjs from prisma/schema.prisma and boundaries/table-database-map.json.
// Database: ${db}. One migration history per database lives next to this file (migrations/).
generator client {
  provider     = "prisma-client"
  output       = "../../../src/prisma/generated-split/${dir}"
  moduleFormat = "cjs"
}

datasource db {
  provider = "postgresql"
}

`;
}

/** Text of the derived schema for one database. Throws when a model in it references a model of another database. */
export function buildSplitSchema(db, schema, models) {
  const kernelOrDb = (m) => models[m]?.db === db || models[m]?.db === 'ALL'; // a model the baseline map does not know yet (merged after it) is simply not in the baseline
  const inDb = schema.models.filter((b) => kernelOrDb(b.name));
  const parts = [splitHeader(db)];
  for (const b of inDb) {
    for (const f of parseFields(b)) {
      if (schema.byName.has(f.type) && !kernelOrDb(f.type)) throw new Error(`cross-database relation: ${b.name}.${f.name} -> ${f.type} (${models[b.name].db} -> ${models[f.type].db})`);
    }
    parts.push([...b.comments, `model ${b.name} {`, ...b.body, '}'].join('\n'));
  }
  return parts.join('\n') + '\n';
}

export function buildConfigTs(db, defaultUrl) {
  const dir = db.toLowerCase();
  return `// DERIVED FILE: do not edit (scripts/data-split.mjs). Prisma 7 config for the ${db} database.
//   npx prisma7 generate --config prisma/split/${dir}.config.ts
//   npx prisma7 migrate deploy --config prisma/split/${dir}.config.ts   (incremental migrations; DATABASE_URL_${db} must point at the ${db} database)
//   node scripts/data-split.mjs bootstrap ${dir}                       (a NEW empty database)
import 'dotenv/config';
import { defineConfig } from '@prisma/prisma7/config';

export default defineConfig({
  // paths are relative to this config file (prisma/split/)
  schema: '${dir}/schema.prisma',
  migrations: { path: '${dir}/migrations' },
  datasource: { url: process.env.DATABASE_URL_${db} ?? process.env.DATABASE_URL ?? '${defaultUrl}' },
});
`;
}

export function payLedgerSumColumns(schema, cfg) {
  const out = {};
  for (const name of cfg.payLedger.models) {
    const b = schema.byName.get(name);
    if (!b) continue;
    out[name] = parseFields(b).filter((f) => /Minor$/.test(f.name) && ['Int', 'BigInt', 'Decimal'].includes(f.type)).map((f) => f.name);
  }
  return out;
}

export function counts(models) {
  const c = { MARKETPLACE: 0, PROVIDER: 0, PLATFORM: 0, REPLICATED: 0 };
  for (const m of Object.values(models)) c[m.db === 'ALL' ? 'REPLICATED' : m.db]++;
  return c;
}

/** Structure-only fingerprint of a derived schema (comments and whitespace ignored) so comment edits do not demand a migration. */
export function schemaFingerprint(text) {
  const norm = text.split('\n').map((l) => l.replace(/\/\/.*$/, '').trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n');
  return createHash('sha256').update(norm).digest('hex');
}

/** Insert order for a set of models: parents of an in-set foreign key first (Kahn, alphabetical among equals). Throws on a cycle. */
export function fkOrder(schema, names) {
  const set = new Set(names);
  const parents = new Map(names.map((n) => [n, new Set()]));
  for (const n of names) for (const f of parseFields(schema.byName.get(n))) if (f.relation?.fields.length && set.has(f.type) && f.type !== n) parents.get(n).add(f.type);
  const out = []; const done = new Set();
  let pending = [...names].sort();
  while (pending.length) {
    const ready = pending.filter((n) => [...parents.get(n)].every((p) => done.has(p)));
    if (!ready.length) throw new Error(`foreign key cycle among: ${pending.join(', ')}`);
    for (const n of ready) { out.push(n); done.add(n); }
    pending = pending.filter((n) => !done.has(n));
  }
  return out;
}
