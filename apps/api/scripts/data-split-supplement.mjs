// Database-level objects that Prisma does not know about (Docs/DATA_SEPARATION_PLAN.md section 6.2): extensions, trigger functions, triggers, CHECK and exclusion constraints,
// partial and expression indexes. They were created by raw SQL migrations in the single database (for example the Pay ledger guards pay_ledger_append_only and ledger_tx_balanced)
// and a database created from schema.prisma alone does NOT have them. This copies them from the live single database (the source of truth) to a new database, for the tables it owns.
//   DATABASE_URL_SOURCE=... DATABASE_URL_<DB>=... node scripts/data-split-supplement.mjs <marketplace|provider|platform> [--dry-run]
// Dry-run (or `--verify`) lists what is missing in the target and exits 1 when anything is missing. Idempotent: objects already present (same name, or same index definition) are skipped.
// Run it at the freeze, right before the backfill: the single database must not get new raw-SQL migrations after that.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { API_ROOT } from './module-dependency-map.mjs';
import { DBS } from './data-split-lib.mjs';

const strip = (u) => { const x = new URL(u); for (const k of ['schema', 'sslmode', 'connection_limit', 'connect_timeout']) x.searchParams.delete(k); return x.toString(); };
const open = async (u) => { const c = new pg.Client({ connectionString: strip(u) }); await c.connect(); return c; };
const q = (id) => `"${id.replace(/"/g, '""')}"`;
const normIndex = (def) => def.replace(/CREATE (UNIQUE )?INDEX \S+ ON/, 'CREATE $1INDEX ON').replace(/public\./g, '');

export function tablesOf(db) {
  const map = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
  const own = Object.entries(map.models).filter(([, m]) => m.db === db || m.db === 'ALL').map(([n]) => n);
  return map.unmanagedTables.db === db ? [...own, ...map.unmanagedTables.tables] : own;
}

async function inventory(c, tables) {
  const ext = (await c.query(`select extname from pg_extension where extname <> 'plpgsql' order by 1`)).rows.map((r) => r.extname);
  const fns = (await c.query(`select p.proname as name, pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind in ('f', 'p') and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1`)).rows;
  const cons = (await c.query(`select cl.relname as tbl, co.conname as name, pg_get_constraintdef(co.oid) as def from pg_constraint co join pg_class cl on cl.oid = co.conrelid
    where co.contype in ('c', 'x') and cl.relnamespace = 'public'::regnamespace and cl.relname = any($1) order by 1, 2`, [tables])).rows;
  const trg = (await c.query(`select cl.relname as tbl, t.tgname as name, pg_get_triggerdef(t.oid) as def from pg_trigger t join pg_class cl on cl.oid = t.tgrelid
    where not t.tgisinternal and cl.relnamespace = 'public'::regnamespace and cl.relname = any($1) order by 1, 2`, [tables])).rows;
  const idx = (await c.query(`select tablename as tbl, indexname as name, indexdef as def from pg_indexes where schemaname = 'public' and tablename = any($1)
    and not exists (select 1 from pg_constraint co where co.conindid = (quote_ident(schemaname) || '.' || quote_ident(indexname))::regclass and co.contype in ('x')) order by 1, 2`, [tables])).rows;
  return { ext, fns, cons, trg, idx };
}

export async function planSupplement(source, target, tables) {
  const s = await inventory(source, tables);
  const t = await inventory(target, tables);
  const have = {
    ext: new Set(t.ext),
    fns: new Set(t.fns.map((x) => x.name)),
    cons: new Set(t.cons.map((x) => `${x.tbl}.${x.name}`)),
    trg: new Set(t.trg.map((x) => `${x.tbl}.${x.name}`)),
    idx: new Set(t.idx.map((x) => normIndex(x.def))),
  };
  return {
    ext: s.ext.filter((x) => !have.ext.has(x)),
    fns: s.fns.filter((x) => !have.fns.has(x.name)), // every public function: trigger bodies call each other; plpgsql binds tables at run time
    cons: s.cons.filter((x) => !have.cons.has(`${x.tbl}.${x.name}`)),
    idx: s.idx.filter((x) => !have.idx.has(normIndex(x.def))),
    trg: s.trg.filter((x) => !have.trg.has(`${x.tbl}.${x.name}`)),
    totals: { extensions: s.ext.length, functions: s.fns.length, constraints: s.cons.length, indexes: s.idx.length, triggers: s.trg.length },
  };
}

export async function applySupplement(source, target, tables, { dryRun = false } = {}) {
  const p = await planSupplement(source, target, tables);
  const pending = { extensions: p.ext.length, functions: p.fns.length, constraints: p.cons.length, indexes: p.idx.length, triggers: p.trg.length };
  if (dryRun) return { pending, totals: p.totals, applied: false };
  await target.query('begin');
  try {
    await target.query('set local check_function_bodies = off');
    for (const e of p.ext) await target.query(`create extension if not exists ${q(e)}`);
    for (const f of p.fns) await target.query(f.def);
    for (const c of p.cons) await target.query(`alter table ${q(c.tbl)} add constraint ${q(c.name)} ${c.def}`);
    for (const i of p.idx) await target.query(i.def);
    for (const t of p.trg) await target.query(t.def);
    await target.query('commit');
  } catch (e) { await target.query('rollback'); throw e; }
  return { pending, totals: p.totals, applied: true };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const d = (process.argv[2] ?? '').toUpperCase();
  if (!DBS.includes(d)) { console.error('usage: data-split-supplement.mjs <marketplace|provider|platform> [--dry-run|--verify]'); process.exit(2); }
  const sUrl = process.env.DATABASE_URL_SOURCE ?? process.env.DATABASE_URL;
  const tUrl = process.env[`DATABASE_URL_${d}`];
  if (!sUrl || !tUrl) { console.error(`DATABASE_URL_SOURCE and DATABASE_URL_${d} are required`); process.exit(2); }
  const key = (u) => { const x = new URL(u); return `${x.hostname}:${x.port || 5432}${x.pathname}`; };
  if (key(sUrl) === key(tUrl)) { console.error('source and target are the same database'); process.exit(2); }
  const source = await open(sUrl); const target = await open(tUrl);
  try {
    const dry = process.argv.includes('--dry-run') || process.argv.includes('--verify');
    const r = await applySupplement(source, target, tablesOf(d), { dryRun: dry });
    console.log(`${d}: ${dry ? 'missing in target' : 'applied'} ${JSON.stringify(r.pending)} (source has ${JSON.stringify(r.totals)})`);
    if (dry && Object.values(r.pending).some((n) => n > 0)) process.exitCode = 1;
  } finally { await source.end(); await target.end(); }
}
