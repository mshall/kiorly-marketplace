// Generated baseline pair for a NEW per-service database (decision A3/K3 of the AH-C2 Phase B ledger note). ADDITIVE: it does not touch the 234-migration history, the live ledger or any
// existing database; every command that connects to a database creates and removes its OWN throwaway PostgreSQL container on 127.0.0.1 (never TEST, LIVE or AWS; no DATABASE_URL is read).
//   node scripts/data-split-baseline.mjs verify <marketplace|platform>      offline (no database, no Docker): baseline regenerates byte-identical, manifest SHA-256 equal to the files
//   node scripts/data-split-baseline.mjs generate <marketplace|platform>    scratch container: writes prisma/split/baseline/<db>/migrations (baseline, supplement, kernel EMPI) + <db>.manifest.json
//   node scripts/data-split-baseline.mjs scratch <marketplace|platform> [--seed-allowlist]
//        scratch container: regenerate twice (SHA-256), regenerate == committed, fresh install timing, ledger rows == file hashes, object counts, drift to the derived schema == allowlist,
//        history-vs-derived catalog difference == allowlist, CHECK rows == committed golden (shared judge, criterion 7), mutants (each must turn a check red)
//   node scripts/data-split-baseline.mjs checks <marketplace|platform>      scratch container: rewrite <db>.check-constraints.json from a fresh install (a new NOT VALID entry is written without expires/reason and fails the judge until a human adds both)
// Inputs: the derived per-database schema (scripts/data-split.mjs schemas), boundaries/table-database-map.json (the owned-model manifest), the 234 history migrations (applied to a scratch "history" database only to FREEZE the supplement).
// The supplement is a committed file: it is never read from a live database at install time.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { API_ROOT } from './module-dependency-map.mjs';
import { DBS, buildPlacement, buildSplitSchema, loadSchema, schemaFingerprint } from './data-split-lib.mjs';
import { planSupplement } from './data-split-supplement.mjs';
import { checkRows, goldenFile, goldenOfflineProblems, ensureJudge, renderGolden, runJudge } from './data-split-check-constraints.mjs';
import {
  PAIR, buildManifest, entryNames, compareToAllowlist, countsOf, diffCatalog, flattenCatalog, ledgerProblems, renderSupplement, sha256, statementsOf, supplementProblems,
} from './data-split-baseline-lib.mjs';

const SPLIT = join(API_ROOT, 'prisma', 'split');
// W657_BASE_DIR (tests only): read the committed pair from a COPY, so the red tests can tamper without touching the repository. `generate` still writes next to the schema unless it is set too.
const BASE_DIR = process.env.W657_BASE_DIR ? process.env.W657_BASE_DIR : join(SPLIT, 'baseline');
const IMAGE = 'postgres:16'; // the TEST engine major version
const say = (m) => process.stdout.write(`${m}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const SUPPORTED = ['marketplace', 'platform']; // the Provider repository owns its own pair

const mapFile = () => JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
/** Owned models of one database (own + replicated kernel). Unmanaged raw-SQL tables are NOT in this list: they enter through their own entry. */
export function ownedModels(db) { return Object.entries(mapFile().models).filter(([, m]) => m.db === db.toUpperCase() || m.db === 'ALL').map(([n]) => n).sort(cmpStr); }
export const inventoryTables = (db) => [...ownedModels(db), ...(unmanaged(db)?.tables ?? [])].sort(cmpStr);
const unmanaged = (db) => { const um = mapFile().unmanagedTables; return um.db === db.toUpperCase() ? um : null; };

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: API_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const prisma = (args, env, input) => {
  const r = spawnSync('npx', ['prisma7', ...args], { cwd: API_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, env, input });
  if (r.status !== 0) throw new Error(`prisma7 ${args.join(' ')} failed (${r.status}): ${(r.stderr || r.stdout).slice(-1500)}`);
  return r.stdout;
};

function deriveSchemas() { sh('node', ['scripts/data-split.mjs', 'schemas']); }
const schemaOf = (d) => join(SPLIT, d, 'schema.prisma');

/** The derived per-database schema TEXT, computed in memory (the offline `verify` must not write into the repository: the P5 reference register sweeps every file). */
export function derivedSchemaText(d) {
  const { models } = buildPlacement();
  return buildSplitSchema(DBS.find((x) => x.toLowerCase() === d), loadSchema(), models);
}

/** The baseline: the derived schema written once, `migrate diff --from-empty` (deterministic, needs no database). */
export function baselineSql(d) {
  const tmp = mkdtempSync(join(tmpdir(), 'w657-diff-'));
  try {
    const out = join(tmp, 'baseline.sql');
    const sch = join(tmp, 'schema.prisma');
    writeFileSync(sch, derivedSchemaText(d));
    prisma(['migrate', 'diff', '--from-empty', '--to-schema', sch, '--script', '--output', out], { ...process.env });
    return readFileSync(out, 'utf8');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// ------------------------------------------------------------------------------------------------------- verify (offline)
function committedFiles(d) {
  const dir = join(BASE_DIR, d, 'migrations');
  if (!existsSync(dir)) return null;
  return Object.fromEntries(readdirSync(dir).filter((n) => /^\d{14}_/.test(n)).sort().map((n) => [n, readFileSync(join(dir, n, 'migration.sql'), 'utf8')]));
}
function verify(d) {
  const files = committedFiles(d);
  const mf = join(BASE_DIR, `${d}.manifest.json`);
  const problems = [];
  if (!files || !existsSync(mf)) problems.push(`no committed pair for ${d} (run generate)`);
  else {
    const manifest = JSON.parse(readFileSync(mf, 'utf8'));
    for (const [n, t] of Object.entries(files)) if (manifest.entries[n]?.sha256 !== sha256(t)) problems.push(`${n}: SHA-256 differs from the manifest`);
    for (const n of Object.keys(manifest.entries)) if (!(n in files)) problems.push(`${n}: in the manifest, not on disk`);
    if (manifest.schemaFingerprint !== schemaFingerprint(derivedSchemaText(d))) problems.push('the derived schema changed since the pair was generated: regenerate (node scripts/data-split-baseline.mjs generate ' + d + ') and review the diff, or add an incremental migration');
    const E = entryNames(!!unmanaged(d));
    if (files[E.baseline] !== baselineSql(d)) problems.push(`${E.baseline}: differs from a fresh derivation of the schema`);
    const um = unmanaged(d);
    // Manifest-independent content checks of the supplement (editing supplement + manifest together must not pass): statement classes, header, every object name present in the 234 history migrations, counts equal the manifest totals.
    // Residual gap, by design: an in-place body edit of an existing object (or a removed object) is only caught by the scratch-container regeneration (`scratch`), not offline.
    const historyDir = join(API_ROOT, 'prisma', 'migrations');
    const historyText = readdirSync(historyDir).filter((n) => /^\d{14}_/.test(n)).sort().map((n) => readFileSync(join(historyDir, n, 'migration.sql'), 'utf8')).join('\n');
    const sp = supplementProblems(files[E.supplement] ?? '', historyText);
    problems.push(...sp.problems);
    const tot = manifest.supplementTotals ?? {};
    for (const [k, v] of [['extensions', sp.seen.ext], ['functions', sp.seen.fns], ['constraints', sp.seen.cons], ['indexes', sp.seen.idx], ['triggers', sp.seen.trg]]) if (tot[k] !== v) problems.push(`supplement: ${v} ${k} in the file, ${tot[k]} in the manifest`);
    if (um && files[E.empi] !== readFileSync(join(API_ROOT, um.ddl), 'utf8')) problems.push(`${E.empi}: differs from ${um.ddl}`);
    problems.push(...goldenOfflineProblems(BASE_DIR, d, manifest));
  }
  if (problems.length) { for (const p of problems) console.error(`data-split-baseline verify: ${p}`); process.exit(1); }
  say(`data-split-baseline verify: OK ${d} (${Object.keys(files).length} entries, baseline regenerated byte-identical)`);
}

// ------------------------------------------------------------------------------------------------------- scratch container
async function freePort() { return new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); }); }
export async function startScratch() {
  const name = `w657-scratch-${process.pid}-${Date.now().toString(36)}`;
  const port = await freePort();
  sh('docker', ['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:5432`, '-e', 'POSTGRES_PASSWORD=scratch', '-e', 'POSTGRES_USER=postgres', IMAGE]);
  const stop = () => { try { sh('docker', ['rm', '-f', name]); } catch { /* already gone */ } };
  process.on('exit', stop); process.on('SIGINT', () => { stop(); process.exit(130); });
  for (let i = 0; i < 60; i++) { try { sh('docker', ['exec', name, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1']); break; } catch { await sleep(500); } }
  await sleep(1500); // the entrypoint restarts the server once after initdb
  for (let i = 0; i < 60; i++) { try { const c = await open(url(port, 'postgres')); await c.end(); break; } catch { await sleep(500); } }
  return { name, port, stop, url: (db) => url(port, db) };
}
const url = (port, db) => `postgresql://postgres:scratch@127.0.0.1:${port}/${db}?schema=public`;
const strip = (u) => { const x = new URL(u); for (const k of ['schema', 'sslmode', 'connection_limit', 'connect_timeout']) x.searchParams.delete(k); return x.toString(); };
async function open(u) { const c = new pg.Client({ connectionString: strip(u) }); await c.connect(); return c; }
async function createDb(sc, name) { const c = await open(sc.url('postgres')); try { await c.query(`create database "${name}"`); } finally { await c.end(); } return sc.url(name); }
const scratchEnv = (u) => { const env = { ...process.env }; for (const k of Object.keys(env)) if (/^DATABASE_URL/.test(k)) delete env[k]; return { ...env, DATABASE_URL: u, DATABASE_URL_MARKETPLACE: u, DATABASE_URL_PLATFORM: u, DATABASE_URL_PROVIDER: u }; };
const assertLoopback = (u) => { if (new URL(u).hostname !== '127.0.0.1') throw new Error('scratch tooling only connects to 127.0.0.1'); };

/** `prisma7 migrate deploy` of a migrations directory (any path) into a scratch database through a temporary, ignored config. */
function deployDir(d, dir, u) {
  assertLoopback(u);
  const cfg = join(SPLIT, `${d}.w657.baseline.config.ts`); // matches the ignored pattern prisma/split/*.config.ts
  writeFileSync(cfg, `import { defineConfig } from '@prisma/prisma7/config';\nexport default defineConfig({ schema: '${d}/schema.prisma', migrations: { path: '${relative(SPLIT, dir).split('\\').join('/')}' }, datasource: { url: process.env.DATABASE_URL as string } });\n`);
  try { prisma(['migrate', 'deploy', '--config', cfg], scratchEnv(u)); } finally { rmSync(cfg, { force: true }); }
}
function diffToSchema(d, u) {
  assertLoopback(u);
  const cfg = join(SPLIT, `${d}.w657.drift.config.ts`);
  writeFileSync(cfg, `import { defineConfig } from '@prisma/prisma7/config';\nexport default defineConfig({ schema: '${d}/schema.prisma', datasource: { url: process.env.DATABASE_URL as string } });\n`);
  const tmp = mkdtempSync(join(tmpdir(), 'w657-drift-'));
  try { const out = join(tmp, 'drift.sql'); prisma(['migrate', 'diff', '--from-config-datasource', '--to-schema', schemaOf(d), '--script', '--output', out, '--config', cfg], scratchEnv(u)); return readFileSync(out, 'utf8'); }
  finally { rmSync(cfg, { force: true }); rmSync(tmp, { recursive: true, force: true }); }
}

// ------------------------------------------------------------------------------------------------------- catalog
export async function catalogInventory(c, tables) {
  const q = async (sql) => (await c.query(sql, [tables])).rows;
  return {
    cols: await q(`select cl.relname tbl, a.attname name, format_type(a.atttypid, a.atttypmod) type, a.attnotnull nn, pg_get_expr(df.adbin, df.adrelid) dflt from pg_attribute a join pg_class cl on cl.oid = a.attrelid left join pg_attrdef df on df.adrelid = a.attrelid and df.adnum = a.attnum where cl.relnamespace = 'public'::regnamespace and cl.relkind = 'r' and a.attnum > 0 and not a.attisdropped and cl.relname = any($1) order by 1, 2`),
    idx: await q(`select tablename tbl, indexname name, indexdef def from pg_indexes where schemaname = 'public' and tablename = any($1) order by 1, 2`),
    cons: await q(`select cl.relname tbl, co.conname name, pg_get_constraintdef(co.oid) def from pg_constraint co join pg_class cl on cl.oid = co.conrelid where co.contype in ('p','u','f','c','x') and cl.relnamespace = 'public'::regnamespace and cl.relname = any($1) order by 1, 2`),
    trg: await q(`select cl.relname tbl, t.tgname name, pg_get_triggerdef(t.oid) def from pg_trigger t join pg_class cl on cl.oid = t.tgrelid where not t.tgisinternal and cl.relnamespace = 'public'::regnamespace and cl.relname = any($1) order by 1, 2`),
  };
}
export async function catalogCounts(c) {
  const one = async (sql) => Number((await c.query(sql)).rows[0].n);
  return countsOf({
    baseTables: await one(`select count(*) n from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`),
    triggers: await one(`select count(*) n from pg_trigger t join pg_class cl on cl.oid = t.tgrelid where not t.tgisinternal and cl.relnamespace = 'public'::regnamespace`),
    checks: await one(`select count(*) n from pg_constraint co join pg_class cl on cl.oid = co.conrelid where co.contype = 'c' and cl.relnamespace = 'public'::regnamespace`),
    notValid: await one(`select count(*) n from pg_constraint co join pg_class cl on cl.oid = co.conrelid where not co.convalidated and cl.relnamespace = 'public'::regnamespace`),
    foreignKeys: await one(`select count(*) n from pg_constraint co join pg_class cl on cl.oid = co.conrelid where co.contype = 'f' and cl.relnamespace = 'public'::regnamespace`),
    indexes: await one(`select count(*) n from pg_indexes where schemaname = 'public'`),
  });
}
const ledgerRows = async (c) => (await c.query('select migration_name as name, checksum, finished_at is not null as finished, rolled_back_at is not null as "rolledBack" from _prisma_migrations')).rows;

// ------------------------------------------------------------------------------------------------------- generate
/** Build the pair in `outDir` (migrations dir). `history` = scratch database with the 234 history migrations applied. Returns { files, manifest }. */
export async function generatePair(d, sc, historyUrl, outDir, tag) {
  deriveSchemas();
  const files = {};
  const um = unmanaged(d);
  const E = entryNames(!!um);
  files[E.baseline] = baselineSql(d);
  if (um) files[E.empi] = readFileSync(join(API_ROOT, um.ddl), 'utf8'); // the raw-SQL kernel tables enter as their own ledger entry, before the supplement
  const target = await createDb(sc, `gen_${tag}`);
  const [src, dst] = [await open(historyUrl), await open(target)];
  let postgres; let plan;
  try {
    await dst.query(files[E.baseline]);
    if (um) await dst.query(files[E.empi]);
    postgres = (await src.query('show server_version')).rows[0].server_version;
    plan = await planSupplement(src, dst, inventoryTables(d));
  } finally { await src.end(); await dst.end(); }
  files[E.supplement] = renderSupplement(plan);
  rmSync(outDir, { recursive: true, force: true });
  for (const [n, t] of Object.entries(files)) { mkdirSync(join(outDir, n), { recursive: true }); writeFileSync(join(outDir, n, 'migration.sql'), t); }
  writeFileSync(join(outDir, 'migration_lock.toml'), '# Please do not edit this file manually\n# It should be added in your version-control system (e.g., Git)\nprovider = "postgresql"\n');
  // expected counts come from a fresh install of exactly these files
  const probe = await createDb(sc, `probe_${tag}`);
  deployDir(d, outDir, probe);
  const pc = await open(probe);
  let counts;
  try { counts = await catalogCounts(pc); } finally { await pc.end(); }
  const totals = { extensions: plan.ext.length, functions: plan.fns.length, constraints: plan.cons.length, indexes: plan.idx.length, triggers: plan.trg.length };
  const manifest = buildManifest({ db: d.toUpperCase(), files, counts, schemaFingerprint: schemaFingerprint(readFileSync(schemaOf(d), 'utf8')), postgres, supplementTotals: totals });
  return { files, manifest, probe };
}

async function historyDb(sc) {
  const u = await createDb(sc, 'history');
  const t0 = Date.now();
  prisma(['migrate', 'deploy'], scratchEnv(u)); // apps/api/prisma/migrations: the 234 history migrations, FREEZE source only
  return { url: u, ms: Date.now() - t0 };
}

async function generateCmd(d) {
  const sc = await startScratch();
  try {
    const h = await historyDb(sc);
    const outDir = join(BASE_DIR, d, 'migrations');
    const { manifest } = await generatePair(d, sc, h.url, outDir, 'one');
    writeFileSync(join(BASE_DIR, `${d}.manifest.json`), JSON.stringify(manifest, null, 2) + '\n');
    say(`generate ${d}: ${Object.keys(manifest.entries).length} entries -> ${relative(API_ROOT, outDir)}; counts ${JSON.stringify(manifest.expectedCounts)}; supplement ${JSON.stringify(manifest.supplementTotals)}`);
  } finally { sc.stop(); }
}

async function checksCmd(d) {
  const judge = ensureJudge();
  deriveSchemas();
  const sc = await startScratch();
  try {
    const u = await createDb(sc, 'checks_install');
    deployDir(d, join(BASE_DIR, d, 'migrations'), u);
    const c = await open(u);
    let rows;
    try { rows = await checkRows(judge, c); } finally { await c.end(); }
    const f = goldenFile(BASE_DIR, d);
    writeFileSync(f, renderGolden(rows, existsSync(f) ? readFileSync(f, 'utf8') : null));
    const r = runJudge(judge, f, rows);
    say(`checks ${d}: ${rows.length} CHECK rows written to ${relative(API_ROOT, f)}${r.status ? `; the judge reports (add expires + reason by hand):\n  ${r.out}` : '; the judge accepts it'}`);
    if (r.status) process.exitCode = 1;
  } finally { sc.stop(); }
}

// ------------------------------------------------------------------------------------------------------- scratch run
const allowlistFile = (d) => join(BASE_DIR, `${d}.drift-allowlist.json`);
const loadAllowlist = (d) => (existsSync(allowlistFile(d)) ? JSON.parse(readFileSync(allowlistFile(d), 'utf8')) : { schemaDiff: [], historyDiff: [] });

async function scratchCmd(d) {
  const results = []; // { name, ok, detail }
  const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); say(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`); };
  const red = (name, r) => check(`mutant: ${name} turns the check red`, r === true, r === true ? '' : 'NOT detected');
  deriveSchemas();
  const sc = await startScratch();
  try {
    say(`scratch container ${sc.name} on 127.0.0.1:${sc.port} (${IMAGE}), removed on exit`);
    const h = await historyDb(sc);
    say(`history database (234 migrations) applied in ${h.ms} ms (freeze source only)`);
    const owned = inventoryTables(d); // owned models + the raw-SQL kernel tables
    const E = entryNames(!!unmanaged(d));
    const committed = committedFiles(d);
    const manifest = JSON.parse(readFileSync(join(BASE_DIR, `${d}.manifest.json`), 'utf8'));
    const tmpOut = mkdtempSync(join(tmpdir(), 'w657-gen-'));

    // T-A5 determinism: two full regenerations, SHA-256 equal, and equal to the committed pair
    const t0 = Date.now();
    const g1 = await generatePair(d, sc, h.url, join(tmpOut, 'one'), 'a');
    const genMs = Date.now() - t0;
    const g2 = await generatePair(d, sc, h.url, join(tmpOut, 'two'), 'b');
    const same = Object.keys(g1.files).every((n) => sha256(g1.files[n]) === sha256(g2.files[n])) && Object.keys(g1.files).length === Object.keys(g2.files).length;
    check('T-A5 determinism: two regenerations give identical SHA-256 for every file', same, Object.entries(g1.manifest.entries).map(([n, e]) => `${n.slice(14)}=${e.sha256.slice(0, 12)}`).join(' '));
    check('regeneration equals the committed pair (the frozen supplement is current)', Object.keys(g1.files).every((n) => committed?.[n] === g1.files[n]) && Object.keys(g1.files).length === Object.keys(committed ?? {}).length);
    check('manifest equals the regenerated manifest (hashes, counts, fingerprint)', JSON.stringify(g1.manifest) === JSON.stringify(manifest));
    say(`generation time (one pair, including the throwaway probe install): ${genMs} ms`);

    // fresh installs of the COMMITTED pair, twice, independent databases
    const dir = join(BASE_DIR, d, 'migrations');
    const installs = [];
    for (const tag of ['i1', 'i2']) {
      const u = await createDb(sc, `inst_${tag}`);
      const t = Date.now();
      deployDir(d, dir, u);
      const ms = Date.now() - t;
      const c = await open(u);
      try { installs.push({ u, ms, counts: await catalogCounts(c), ledger: await ledgerRows(c), inv: flattenCatalog(await catalogInventory(c, owned)) }); } finally { await c.end(); }
    }
    const [i1, i2] = installs;
    say(`fresh install time: ${i1.ms} ms and ${i2.ms} ms (migrate deploy of ${Object.keys(committed).length} entries)`);
    check('T-A1/T-A2 ledger: rows equal the entries, none unfinished or rolled back, checksum equals the file SHA-256', ledgerProblems(i1.ledger, committed).length === 0 && i1.ledger.length === Object.keys(committed).length, `rows=${i1.ledger.length} problems=${JSON.stringify(ledgerProblems(i1.ledger, committed))}`);
    const exp = manifest.expectedCounts;
    check('T-A3/T-A4 object counts equal the committed expected counts', JSON.stringify(i1.counts) === JSON.stringify(exp), `got ${JSON.stringify(i1.counts)} expected ${JSON.stringify(exp)}`);
    const nonOwned = i1.counts.baseTables - owned.length - 1;
    check('T-A3 non-owned tables = 0 (base tables = owned models + ledger + unmanaged)', nonOwned === 0, `owned+unmanaged=${owned.length} baseTables=${i1.counts.baseTables} nonOwned=${nonOwned}`);
    check('T-A6 two independent installs have identical owned-table catalogs', diffCatalog(i1.inv, i2.inv).length === 0 && JSON.stringify(i1.counts) === JSON.stringify(i2.counts), `${Object.keys(i1.inv).length} objects compared`);

    // Criterion 7: every CHECK row of the fresh install equals the committed golden (shared judge, pinned by commit and file hash; exact by table and name, NOT VALID entries expire)
    const judge = ensureJudge();
    const goldenPath = goldenFile(BASE_DIR, d);
    const goldenRaw = readFileSync(goldenPath, 'utf8');
    const rowsOf = async (u) => { const c = await open(u); try { return await checkRows(judge, c); } finally { await c.end(); } };
    const [rows1, rows2] = [await rowsOf(i1.u), await rowsOf(i2.u)];
    const judged = runJudge(judge, goldenPath, rows1);
    check('criterion 7: CHECK constraints of the fresh install equal the committed golden (shared judge)', judged.status === 0, `rows=${rows1.length} exit=${judged.status} ${judged.out.slice(0, 600)}`);
    check('criterion 7: the second independent install has the identical CHECK rows', JSON.stringify(rows1) === JSON.stringify(rows2));

    // T-A7 drift to the schema derived from Prisma == committed allowlist
    const al = loadAllowlist(d);
    const observedSchemaDiff = statementsOf(diffToSchema(d, i1.u));
    const cmpSchema = compareToAllowlist(observedSchemaDiff, al.schemaDiff.map((e) => e.item));
    check('T-A7 drift of the installed database to the derived schema equals the committed allowlist exactly', cmpSchema.equal, `observed=${observedSchemaDiff.length} allowlisted=${al.schemaDiff.length} unexpected=${JSON.stringify(cmpSchema.unexpected).slice(0, 400)} stale=${JSON.stringify(cmpSchema.stale).slice(0, 400)}`);
    // T-A9 history-vs-derived catalog difference == committed allowlist
    const hc = await open(h.url);
    let hist;
    try { hist = flattenCatalog(await catalogInventory(hc, owned)); } finally { await hc.end(); }
    const observedHist = diffCatalog(hist, i1.inv);
    const cmpHist = compareToAllowlist(observedHist, al.historyDiff.map((e) => e.item));
    check('T-A9 history-vs-derived object differences equal the committed allowlist exactly', cmpHist.equal, `observed=${observedHist.length} allowlisted=${al.historyDiff.length} unexpected=${JSON.stringify(cmpHist.unexpected).slice(0, 400)} stale=${JSON.stringify(cmpHist.stale).slice(0, 400)}`);
    if (process.argv.includes('--seed-allowlist')) {
      const keep = (list, items) => items.map((item) => list.find((e) => e.item === item) ?? { item, owner: 'UNREVIEWED', reason: 'UNREVIEWED', removalCondition: 'UNREVIEWED' });
      writeFileSync(allowlistFile(d), JSON.stringify({ _doc: 'Known differences, reviewed by hand (owner, reason, removal condition per item). schemaDiff = statements of `prisma migrate diff` from the installed database to the derived schema; historyDiff = objects (table|class|name) that differ between a database built from the 234 history migrations and one built from the generated pair. The scratch run requires an exact match in both directions.', database: d.toUpperCase(), schemaDiff: keep(al.schemaDiff, observedSchemaDiff), historyDiff: keep(al.historyDiff, observedHist) }, null, 2) + '\n');
      say(`allowlist seeded at ${relative(API_ROOT, allowlistFile(d))}: review every UNREVIEWED entry by hand`);
    }
    check('allowlist has no UNREVIEWED entry', ![...al.schemaDiff, ...al.historyDiff].some((e) => [e.owner, e.reason, e.removalCondition].includes('UNREVIEWED')));

    // MUTANTS (scratch databases only): each seeded fault must turn the matching check red
    const mut = async (tag, sql) => { const u = await createDb(sc, `mut_${tag}`); deployDir(d, dir, u); const c = await open(u); try { for (const s of sql) await c.query(s); return { u, c2: await open(u) }; } finally { await c.end(); } };
    {
      const m = await mut('extra', ['create table "SeededExtraTable" (id int)']);
      try { red('a seeded extra table (drift allowlist)', !compareToAllowlist(statementsOf(diffToSchema(d, m.u)), al.schemaDiff.map((e) => e.item)).equal); } finally { await m.c2.end(); }
    }
    {
      const c0 = await open(i1.u); let chk;
      try { chk = (await c0.query(`select cl.relname tbl, co.conname name from pg_constraint co join pg_class cl on cl.oid = co.conrelid where co.contype = 'c' and cl.relnamespace = 'public'::regnamespace order by 1, 2 limit 1`)).rows[0]; } finally { await c0.end(); }
      const m = await mut('nocheck', [`alter table "${chk.tbl}" drop constraint "${chk.name}"`]);
      try { red('a CHECK constraint removed from the install (expected counts)', JSON.stringify(await catalogCounts(m.c2)) !== JSON.stringify(exp)); } finally { await m.c2.end(); }
    }
    {
      const c0 = await open(i1.u); let trg;
      try { trg = (await c0.query(`select cl.relname tbl, t.tgname name from pg_trigger t join pg_class cl on cl.oid = t.tgrelid where not t.tgisinternal and cl.relnamespace = 'public'::regnamespace order by 1, 2 limit 1`)).rows[0]; } finally { await c0.end(); }
      const m = await mut('notrigger', [`drop trigger "${trg.name}" on "${trg.tbl}"`]);
      try { red('a trigger removed from the install (expected counts)', JSON.stringify(await catalogCounts(m.c2)) !== JSON.stringify(exp)); } finally { await m.c2.end(); }
    }
    {
      const col = Object.keys(i1.inv).find((k) => /\|col\|updatedAt$/.test(k) && !/DEFAULT/.test(i1.inv[k]) && hist[k] === i1.inv[k]); // a column that is equal today, so the change is a NEW difference
      const [tbl] = col.split('|');
      const m = await mut('default', [`alter table "${tbl}" alter column "updatedAt" set default CURRENT_TIMESTAMP`]);
      try { const inv = flattenCatalog(await catalogInventory(m.c2, owned)); red('a changed column default (history parity allowlist)', !compareToAllowlist(diffCatalog(hist, inv), al.historyDiff.map((e) => e.item)).equal); } finally { await m.c2.end(); }
    }
    {
      const m = await mut('unfinished', [`insert into _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count) values ('w657', 'x', 'w657_unfinished', now(), 0)`]);
      try { red('an unfinished ledger row', ledgerProblems(await ledgerRows(m.c2), committed).length > 0); } finally { await m.c2.end(); }
    }
    {
      const tampered = { ...committed, [E.supplement]: committed[E.supplement].replace('SET check_function_bodies = off;', 'SET check_function_bodies = on;') };
      red('a supplement file edited after install (checksum vs file SHA-256)', ledgerProblems(i1.ledger, tampered).length > 0);
      red('a supplement edited after generation (manifest SHA-256)', sha256(tampered[E.supplement]) !== manifest.entries[E.supplement].sha256);
    }
    {
      const tmpG = mkdtempSync(join(tmpdir(), 'w657-golden-'));
      const j = (rows, raw = goldenRaw, today) => { const gp = join(tmpG, 'g.json'); writeFileSync(gp, raw); return runJudge(judge, gp, rows, today).status === 1; };
      const mrows = (fn) => { const r = rows1.map((x) => ({ ...x })); fn(r); return r; };
      red('judge: a CHECK dropped from the install', j(mrows((r) => { r.pop(); })));
      red('judge: a CHECK added to the install', j(mrows((r) => { r.push({ table: 'SeededTable', name: 'SeededTable_chk', definition: 'CHECK ((id > 0))', validated: true }); })));
      red('judge: a CHECK renamed with the same count', j(mrows((r) => { r[0].name = `${r[0].name}_renamed`; })));
      red('judge: a CHECK definition changed', j(mrows((r) => { r[0].definition = `${r[0].definition} AND (1 = 1)`; })));
      red('judge: a validated flag flipped', j(mrows((r) => { r[0].validated = !r[0].validated; })));
      const g = JSON.parse(goldenRaw);
      red('judge: the golden count assertion', j(rows1, JSON.stringify({ ...g, count: g.count + 1 })));
      if (g.constraints.some((e) => e.validated === false)) red('judge: a NOT VALID entry past its expires', j(rows1, goldenRaw, '9999-01-01'));
      rmSync(tmpG, { recursive: true, force: true });
    }
    red('a stale allowlist entry', !compareToAllowlist(observedSchemaDiff, [...al.schemaDiff.map((e) => e.item), 'DROP TABLE "NeverThere"']).equal);
    rmSync(tmpOut, { recursive: true, force: true });
  } finally { sc.stop(); }
  const failed = results.filter((r) => !r.ok);
  say(failed.length ? `scratch: ${failed.length} CHECK(S) FAILED: ${failed.map((f) => f.name).join('; ')}` : `scratch: ALL CHECKS PASSED (${results.length})`);
  process.exit(failed.length ? 1 : 0);
}

// ------------------------------------------------------------------------------------------------------- main
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, d] = process.argv.slice(2);
  if (!['verify', 'generate', 'scratch', 'checks'].includes(cmd) || !SUPPORTED.includes(d)) { console.error(`usage: data-split-baseline.mjs <verify|generate|scratch|checks> <${SUPPORTED.join('|')}>`); process.exit(2); }
  try { if (cmd === 'verify') verify(d); else if (cmd === 'generate') await generateCmd(d); else if (cmd === 'checks') await checksCmd(d); else await scratchCmd(d); } catch (e) { console.error(e.stack ?? e.message); process.exit(1); }
}
