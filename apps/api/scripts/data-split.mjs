// Three-database split tooling (Docs/DATA_SEPARATION_PLAN.md). Static analysis only: never connects to a database.
//   node scripts/data-split.mjs sync            regenerate boundaries/table-database-map.json (committed) and the derived per-database schemas and configs (gitignored)
//   node scripts/data-split.mjs schemas         derived per-database schemas and configs only (before `prisma generate --config prisma/split/<db>.config.ts`)
//   node scripts/data-split.mjs check           CI gate: every model placed, no cross-database relation, map fresh, derived schemas build (exit 1 otherwise)
//   node scripts/data-split.mjs report [--write]   cross-database access, resolution per table, transaction and raw-SQL hazards
//   node scripts/data-split.mjs migration-new <name> [--base <ref>]   incremental migration per database (diff of derived schemas, no database needed)
//   node scripts/data-split.mjs bootstrap <db> [--dry-run]            create a NEW empty database from the derived schema (DATABASE_URL_<DB>) plus the raw-SQL objects of the live single database (DATABASE_URL_SOURCE)
//   node scripts/data-split.mjs summary         counts per database (JSON)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { API_ROOT } from './module-dependency-map.mjs';
import { DBS, parseSchema, analyseCrossAccess, buildConfigTs, buildPlacement, buildSplitSchema, counts, crossDbRelations, loadSchema, payLedgerSumColumns, schemaFingerprint } from './data-split-lib.mjs';

// Placeholder so `prisma7 generate` works without a database (same idea as prisma7.config.ts); real URLs come from DATABASE_URL_<DB>.
const DEFAULT_URL = 'postgresql://postgres:postgres@127.0.0.1:5433/kiorly_platform?schema=public';
const MAP_FILE = join(API_ROOT, 'boundaries', 'table-database-map.json');
const MODEL_DATABASES_JSON = join(API_ROOT, 'boundaries', 'generated', 'model-databases.json');
const ACCESS_FILE = join(API_ROOT, 'boundaries', 'data-split-access.json');

const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

export function buildArtifacts() {
  const schema = loadSchema();
  const p = buildPlacement();
  const { cfg, models, kernel } = p;
  const problems = [];
  // D3: names in config must exist
  const known = new Set(schema.models.map((b) => b.name));
  const mustExist = [...Object.keys(cfg.overrides), ...cfg.payLedger.models, ...cfg.eventAppend.models, ...Object.keys(cfg.resolutions).filter((k) => !k.startsWith('_'))];
  for (const n of mustExist) if (!known.has(n)) problems.push(`D3 data-split.json names a model that is not in schema.prisma: ${n}`);
  for (const n of cfg.replicatedKernel.models) if (!known.has(n)) console.warn(`data-split: replicated kernel model ${n} is not in schema.prisma yet (added by a later PR)`);
  for (const [n, o] of Object.entries(cfg.overrides)) if (!DBS.includes(o.db)) problems.push(`D3 override ${n} has invalid db ${o.db}`);
  // D6: Pay ledger is single-writer: every ledger table in PLATFORM
  for (const n of cfg.payLedger.models) if (models[n] && models[n].db !== 'PLATFORM') problems.push(`D6 Pay ledger model ${n} must be owned by PLATFORM (single writer), found ${models[n].db}`);
  // D7: tables that raw SQL migrations create but schema.prisma does not model must be declared (placed) in data-split.json
  const created = new Set();
  const migDir = join(API_ROOT, 'prisma', 'migrations');
  for (const d of readdirSync(migDir)) {
    const f = join(migDir, d, 'migration.sql');
    if (!existsSync(f)) continue;
    const sql = readFileSync(f, 'utf8');
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?"(\w+)"/g)) created.add(m[1]);
    for (const m of sql.matchAll(/DROP TABLE (?:IF EXISTS )?(?:public\.)?"(\w+)"/g)) created.delete(m[1]);
  }
  const declared = new Set(cfg.unmanagedTables.tables);
  const retired = new Set(cfg.retiredTables?.tables ?? []);
  for (const n of created) if (!known.has(n) && !declared.has(n) && !retired.has(n)) problems.push(`D7 migrations create table ${n} which is not a Prisma model and not declared in data-split.json unmanagedTables (it would be missing from the split databases)`);
  for (const n of declared) if (known.has(n)) problems.push(`D7 ${n} is declared unmanaged but is a Prisma model`); else if (!created.has(n)) problems.push(`D7 unmanaged table ${n} is not created by any migration`);
  // D7b: a RETIRED table is created by the legacy history only, is not a model, is placed nowhere, and its retirement is written in the Marketplace split history (quarantine rename or drop).
  const splitSql = (() => { const d = join(API_ROOT, 'prisma', 'split', 'marketplace', 'migrations'); return existsSync(d) ? readdirSync(d).map((m) => join(d, m, 'migration.sql')).filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8')).join('\n') : ''; })();
  for (const n of retired) {
    if (known.has(n)) problems.push(`D7b ${n} is declared retired but is a Prisma model`);
    else if (declared.has(n)) problems.push(`D7b ${n} is declared both unmanaged and retired`);
    else if (!created.has(n)) problems.push(`D7b retired table ${n} is not created by any legacy migration (stale row: delete it)`);
    else if (!new RegExp(`ALTER TABLE "${n}" RENAME TO "${n}_p5_retired"|DROP TABLE "${n}_p5_retired"`).test(splitSql)) problems.push(`D7b retired table ${n} has no quarantine or drop statement in prisma/split/marketplace/migrations`);
  }
  // D2: cross-database relations
  const rel = crossDbRelations(schema, models, kernel);
  for (const r of rel) problems.push(`D2 cross-database ${r.fk ? 'foreign key' : 'back-relation'}: ${r.model}.${r.field} -> ${r.target} (${r.from} -> ${r.to}); replace with an id reference validated through a port`);
  const map = {
    _doc: 'GENERATED by scripts/data-split.mjs sync from schema.prisma, table-ownership.json, classification.json, data-split.json. Do not hand-edit. db ALL = replicated kernel table (one copy per database). basis: declared = table-ownership.json decision, inferred = single non-shared zone using it (SHARED to PLATFORM), override = data-split.json, replicated-kernel.',
    counts: counts(models),
    databases: Object.fromEntries(DBS.map((d) => [d, cfg.databases[d].env])),
    replicatedKernel: [...kernel].filter((n) => known.has(n)).sort(),
    unmanagedTables: { db: cfg.unmanagedTables.db, ddl: cfg.unmanagedTables.ddl, tables: cfg.unmanagedTables.tables },
    payLedger: { models: [...cfg.payLedger.models].sort(), sumColumns: payLedgerSumColumns(schema, cfg), moveOrder: 'last' },
    models: sortObj(models),
  };
  // committed (freshness checked) versus local (derived on demand, gitignored: they copy stored values of the monolith schema, so they are never committed)
  const files = { [MAP_FILE]: JSON.stringify(map, null, 2) + '\n' };
  // consumer-provided input of @kiorly/platform (KIORLY_CONSUMER_INPUTS_DIR, default boundaries/generated): which database owns each model
  files[MODEL_DATABASES_JSON] = JSON.stringify(Object.fromEntries(Object.entries(map.models).map(([k, v]) => [k, v.db])), null, 1) + '\n';
  const local = {};
  if (!problems.length) {
    for (const db of DBS) {
      local[join(API_ROOT, 'prisma', 'split', db.toLowerCase(), 'schema.prisma')] = buildSplitSchema(db, schema, models);
      local[join(API_ROOT, 'prisma', 'split', `${db.toLowerCase()}.config.ts`)] = buildConfigTs(db, DEFAULT_URL);
    }
  }
  return { files, local, problems, map, schema, placement: p };
}

const cmd = process.argv[2] ?? 'check';
if (cmd === 'sync' || cmd === 'schemas') {
  const { files, local, problems } = buildArtifacts();
  if (problems.length) { for (const m of problems) console.error(m); process.exit(1); }
  const all = cmd === 'sync' ? { ...files, ...local } : local;
  for (const [f, text] of Object.entries(all)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
  console.log(`data-split: wrote ${Object.keys(all).length} files`);
} else if (cmd === 'check') {
  const { files, problems } = buildArtifacts();
  for (const [f, text] of Object.entries(files)) {
    const rel = f.slice(API_ROOT.length + 1);
    const real = f;
    if (!existsSync(real)) problems.push(`D4 missing generated file ${rel}; run: npm run data-split:sync -w apps/api`);
    else if (readFileSync(real, 'utf8') !== text) problems.push(`D4 ${rel} is stale (new or changed models, ownership or overrides); run: npm run data-split:sync -w apps/api and review the placement of the new models`);
  }
  // D5: a structural change to a derived schema needs a migration in that database's own history (prisma/split/<db>/migrations)
  const a = buildArtifacts();
  for (const db of DBS) {
    const sch = a.local[join(API_ROOT, 'prisma', 'split', db.toLowerCase(), 'schema.prisma')];
    const st = join(API_ROOT, 'prisma', 'split', `${db.toLowerCase()}.state.json`);
    if (!sch) continue;
    if (!existsSync(st)) { problems.push(`D5 ${db} has no migration history state (prisma/split/${db.toLowerCase()}.state.json); run: node scripts/data-split.mjs state`); continue; }
    if (JSON.parse(readFileSync(st, 'utf8')).schemaFingerprint !== schemaFingerprint(sch)) problems.push(`D5 the ${db} schema changed structurally since its last migration; run: npm run data-split:migration-new -w apps/api -- <name> (diffs against origin/main)`);
  }
  if (problems.length) { for (const m of problems) console.error(`data-split ${m}`); process.exit(1); }
  console.log('data-split: OK (every model placed, no cross-database relation, map fresh, derived schemas build)');
} else if (cmd === 'summary') {
  const { map } = buildArtifacts();
  console.log(JSON.stringify(map.counts, null, 2));
} else if (cmd === 'report') {
  const { placement } = buildArtifacts();
  const a = analyseCrossAccess(placement);
  const byMode = {}; const edges = {};
  for (const [m, e] of Object.entries(a.cross)) {
    byMode[e.mode] = (byMode[e.mode] ?? 0) + 1;
    for (const d of Object.keys(e.foreign)) { const k = `${d} -> ${e.owner}`; edges[k] = (edges[k] ?? 0) + 1; }
  }
  const out = {
    _doc: 'SNAPSHOT (static scan of apps/api/src, regenerate with: npm run data-split:report -- --write). Not freshness-checked in CI. cross[Model] = how databases other than the owner reach the table today and how the split resolves it: OWNER_API (owner port, reads and writes), READ_REPLICA (read-only elsewhere: event-fed ReplicaRecord), EVENT_APPEND (append-only: the other side emits an event, owner appends from its inbox).',
    summary: { crossAccessModels: Object.keys(a.cross).length, byMode, edges: sortObj(edges), touchedByBothZones: a.bothZones.length, filesTouchingMoreThanOneDatabase: a.mixedFiles, transactionHazards: a.txHazards.length, rawSqlHazards: a.rawHazards.length },
    touchedByBothZones: a.bothZones,
    cross: sortObj(a.cross),
    transactionHazards: a.txHazards,
    rawSqlHazards: a.rawHazards,
  };
  if (process.argv.includes('--write')) { writeFileSync(ACCESS_FILE, JSON.stringify(out, null, 2) + '\n'); console.log(`wrote ${ACCESS_FILE}`); }
  console.log(JSON.stringify(out.summary, null, 2));
} else if (cmd === 'migration-new' || cmd === 'state') {
  // Per-database migration history (one per database): prisma/split/<db>/migrations holds only INCREMENTAL migrations, created here as the diff between the derived
  // schema of a base git ref (default origin/main) and of the working tree; prisma/split/<db>.state.json holds the fingerprint of the derived schema at the last one.
  // The initial schema of a database is never committed (it would copy stored default values of the monolith schema): `bootstrap` generates it for a new, empty database.
  const { local, problems } = buildArtifacts();
  if (problems.length) { for (const m of problems) console.error(m); process.exit(1); }
  const name = (process.argv[3] ?? '').replace(/[^a-z0-9_]/gi, '_');
  if (cmd === 'migration-new' && !name) { console.error('usage: data-split.mjs migration-new <name> [--base <git-ref>]'); process.exit(2); }
  for (const [f, text] of Object.entries(local)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); } // derived schemas on disk
  const baseRef = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : 'origin/main';
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const git = (...a) => execFileSync('git', a, { cwd: API_ROOT, encoding: 'utf8', maxBuffer: 256 << 20 });
  let baseSchema = null;
  if (cmd === 'migration-new') {
    const baseText = git('show', `${baseRef}:apps/api/prisma/schema.prisma`);
    const baseMap = JSON.parse(git('show', `${baseRef}:apps/api/boundaries/table-database-map.json`));
    const blocks = parseSchema(baseText).filter((b) => b.kind === 'model');
    baseSchema = { models: blocks, byName: new Map(blocks.map((b) => [b.name, b])), models_map: baseMap.models };
  }
  for (const db of DBS) {
    const d = db.toLowerCase();
    const dir = join(API_ROOT, 'prisma', 'split', d, 'migrations');
    const sch = join(API_ROOT, 'prisma', 'split', d, 'schema.prisma');
    const stateFile = join(API_ROOT, 'prisma', 'split', `${d}.state.json`);
    const fp = schemaFingerprint(local[sch]);
    const writeState = () => writeFileSync(stateFile, JSON.stringify({ _doc: 'Fingerprint of the derived schema of this database at its last incremental migration (scripts/data-split.mjs). Comments and whitespace are ignored.', schemaFingerprint: fp }, null, 2) + '\n');
    if (cmd === 'state') { writeState(); console.log(`${db}: state written`); continue; }
    const baseText = buildSplitSchema(db, baseSchema, baseSchema.models_map);
    if (schemaFingerprint(baseText) === fp) { console.log(`${db}: no structural change against ${baseRef}`); writeState(); continue; }
    const tmp = join(API_ROOT, 'prisma', 'split', d, 'schema.base.tmp.prisma');
    writeFileSync(tmp, baseText);
    let sql;
    try { sql = execFileSync('npx', ['prisma7', 'migrate', 'diff', '--from-schema', tmp, '--to-schema', sch, '--script'], { cwd: API_ROOT, encoding: 'utf8', maxBuffer: 256 << 20 }); } finally { rmSync(tmp, { force: true }); }
    const mdir = join(dir, `${stamp}_${name}`);
    mkdirSync(mdir, { recursive: true }); writeFileSync(join(mdir, 'migration.sql'), sql);
    writeFileSync(join(dir, 'migration_lock.toml'), '# Please do not edit this file manually\n# It should be added in your version-control system (e.g., Git)\nprovider = "postgresql"\n');
    writeState();
    console.log(`${db}: wrote ${mdir.slice(API_ROOT.length + 1)}`);
  }
} else if (cmd === 'bootstrap') {
  // Create the schema of ONE new, empty database from the derived schema and mark every committed incremental migration as applied.
  //   DATABASE_URL_<DB>=... node scripts/data-split.mjs bootstrap <marketplace|provider|platform>
  const d = (process.argv[3] ?? '').toLowerCase();
  const db = DBS.find((x) => x.toLowerCase() === d);
  if (!db) { console.error('usage: data-split.mjs bootstrap <marketplace|provider|platform>'); process.exit(2); }
  const url = process.env[`DATABASE_URL_${db}`];
  if (!url) { console.error(`DATABASE_URL_${db} must point at the empty ${db} database`); process.exit(2); }
  const a = buildArtifacts();
  const { local, problems } = a;
  if (problems.length) { for (const m of problems) console.error(m); process.exit(1); }
  for (const [f, text] of Object.entries(local)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
  const cfg = join('prisma', 'split', `${d}.config.ts`);
  const sch = join('prisma', 'split', d, 'schema.prisma');
  const run = (args, input) => execFileSync('npx', ['prisma7', ...args], { cwd: API_ROOT, encoding: 'utf8', input, maxBuffer: 256 << 20, env: process.env });
  const sql = run(['migrate', 'diff', '--from-empty', '--to-schema', sch, '--script']);
  if (process.argv.includes('--dry-run')) { console.log(`${db}: bootstrap would run ${sql.split('\n').filter((l) => /^CREATE TABLE/.test(l)).length} CREATE TABLE statements; no change made`); process.exit(0); }
  const dir = join(API_ROOT, 'prisma', 'split', d, 'migrations');
  const incr = existsSync(dir) ? readdirSync(dir).filter((n) => /^\d{14}_/.test(n)).sort() : [];
  {
    // create the migrations table without applying anything (empty temp history), then mark the committed ones applied
    const tmpDir = join(API_ROOT, 'prisma', 'split', d, '.empty-history');
    mkdirSync(tmpDir, { recursive: true }); writeFileSync(join(tmpDir, 'migration_lock.toml'), 'provider = "postgresql"\n');
    const tmpCfg = join('prisma', 'split', `${d}.empty.config.ts`);
    writeFileSync(join(API_ROOT, tmpCfg), readFileSync(join(API_ROOT, cfg), 'utf8').replace(`${d}/migrations`, `${d}/.empty-history`));
    try { run(['migrate', 'deploy', '--config', tmpCfg]); } finally { rmSync(join(API_ROOT, tmpCfg), { force: true }); rmSync(tmpDir, { recursive: true, force: true }); }
    run(['db', 'execute', '--config', cfg, '--stdin'], sql);
    const um = a.map.unmanagedTables;
    if (um.db === db) run(['db', 'execute', '--config', cfg, '--stdin'], readFileSync(join(API_ROOT, um.ddl), 'utf8'));
    for (const n of incr) run(['migrate', 'resolve', '--applied', n, '--config', cfg]);
  }
  // Raw-SQL objects Prisma does not know about (triggers such as the Pay ledger guards, CHECK constraints, partial indexes, extensions) come from the live single database.
  if (process.argv.includes('--no-supplement')) console.warn(`${db}: WARNING --no-supplement: this database has NO triggers, CHECK constraints or raw indexes of the single database (for example the Pay ledger guards). Never use it for real work.`);
  else {
    if (!process.env.DATABASE_URL_SOURCE) { console.error(`${db}: schema created, but DATABASE_URL_SOURCE (the live single database) is required to copy triggers, CHECK constraints and raw indexes: run scripts/data-split-supplement.mjs ${d}`); process.exit(3); }
    const sup = await import('./data-split-supplement.mjs');
    const pg = (await import('pg')).default;
    const mk = async (u) => { const x = new URL(u); for (const k of ['schema', 'sslmode', 'connection_limit', 'connect_timeout']) x.searchParams.delete(k); const c = new pg.Client({ connectionString: x.toString() }); await c.connect(); return c; };
    const [sc, tc] = [await mk(process.env.DATABASE_URL_SOURCE), await mk(url)];
    try { const r = await sup.applySupplement(sc, tc, sup.tablesOf(db)); console.log(`${db}: supplement applied ${JSON.stringify(r.pending)}`); } finally { await sc.end(); await tc.end(); }
  }
  console.log(`${db}: bootstrapped (${incr.length} incremental migrations marked applied)`);
} else if (cmd === 'selftest') {
  // Fixture proof that the gate catches what it must (run by src/data-split/data-split.unit.spec.ts).
  const text = `model A {\n  id String @id\n  bId String\n  b B @relation(fields: [bId], references: [id])\n}\nmodel B {\n  id String @id\n  as A[]\n}\nmodel K {\n  id String @id\n}\n`;
  const blocks = parseSchema(text); const models = blocks.filter((b) => b.kind === 'model');
  const schema = { models, byName: new Map(models.map((b) => [b.name, b])) };
  const place = (a, b) => ({ A: { db: a }, B: { db: b }, K: { db: 'ALL' } });
  const same = buildSplitSchema('PROVIDER', schema, place('PROVIDER', 'PROVIDER'));
  let threw = '';
  try { buildSplitSchema('PROVIDER', schema, place('PROVIDER', 'PLATFORM')); } catch (e) { threw = e.message; }
  const rel = crossDbRelations(schema, place('PROVIDER', 'PLATFORM'), new Set(['K']));
  const relSame = crossDbRelations(schema, place('PROVIDER', 'PROVIDER'), new Set(['K']));
  console.log(JSON.stringify({ sameDbHasKernel: /model K \{/.test(same) && /model A \{/.test(same), threw, crossRelations: rel.length, fkRelations: rel.filter((r) => r.fk).length, sameDbRelations: relSame.length }));
} else { console.error(`unknown command ${cmd}`); process.exit(2); }
