// Move the synthetic TEST data of the single database into the three databases (Docs/DATA_SEPARATION_PLAN.md section 6). TEST ONLY.
//   node scripts/data-split-backfill.mjs plan
//   node scripts/data-split-backfill.mjs run      --group <marketplace|provider|platform|kernel|pay-ledger|all> [--apply] [--batch 500] [--report file.json] [--ledger-approved-test-only]
//   node scripts/data-split-backfill.mjs verify   --group <...>                 count + digest (+ Pay sums) of source against target, no writes
//   node scripts/data-split-backfill.mjs rollback --group <...> --apply         TRUNCATE the TARGET tables of a group (source is never modified)
// Env: DATABASE_URL_SOURCE (default DATABASE_URL) = the current single database; DATABASE_URL_MARKETPLACE / _PROVIDER / _PLATFORM = the new, bootstrapped databases.
// Safety: dry-run by default; the source is only ever read (no DELETE, TRUNCATE or DROP on it); a target equal to the source is refused; rows are copied verbatim and idempotently
// (ON CONFLICT DO NOTHING, parents before children); the Pay ledger group is last, needs --ledger-approved-test-only and is refused in pilot/prod-class environments.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { API_ROOT } from './module-dependency-map.mjs';
import { DBS, fkOrder, loadSchema } from './data-split-lib.mjs';

// column ORDER may differ (the single database grew by ALTER TABLE, a new one is created from the schema): compared as sets, copied by name
// keep every value as the server sent it so a copy is byte-exact (no Date/number round trip)
for (const oid of [20, 1082, 1114, 1184, 1700, 114, 3802]) pg.types.setTypeParser(oid, (v) => v);

const q = (id) => `"${id.replace(/"/g, '""')}"`;
const argv = process.argv.slice(2);
const cmd = argv[0] ?? 'plan';
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const map = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
const schema = loadSchema();
const ledger = new Set(map.payLedger.models);
const KERNEL_COPY_ALL = ['KvState']; // namespaced keys: every database gets a full copy
const KERNEL_PARTITION = 'OutboxEvent'; // open rows follow their aggregate's database, history stays in PLATFORM
const KERNEL_EMPTY = ['InboxEvent', 'ReplicaRecord']; // new tables, nothing to move
const byDb = (db, pred = () => true) => Object.entries(map.models).filter(([n, m]) => m.db === db && pred(n)).map(([n]) => n);

export function groups() {
  const g = {
    marketplace: { db: 'MARKETPLACE', tables: fkOrder(schema, byDb('MARKETPLACE')) },
    provider: { db: 'PROVIDER', tables: fkOrder(schema, byDb('PROVIDER')) },
    platform: { db: 'PLATFORM', tables: [...fkOrder(schema, byDb('PLATFORM', (n) => !ledger.has(n))), ...map.unmanagedTables.tables] }, // + raw-SQL EMPI tables, parents first
    kernel: { db: 'ALL', tables: [...KERNEL_COPY_ALL, KERNEL_PARTITION] },
    'pay-ledger': { db: 'PLATFORM', tables: fkOrder(schema, byDb('PLATFORM', (n) => ledger.has(n))), ledger: true },
  };
  return g;
}
const ORDER = ['marketplace', 'provider', 'platform', 'kernel', 'pay-ledger']; // the Pay ledger moves last

const urlKey = (u) => { const x = new URL(u); return `${x.hostname}:${x.port || 5432}${x.pathname}`; };
function connectionUrls() {
  const source = process.env.DATABASE_URL_SOURCE ?? process.env.DATABASE_URL;
  if (!source) throw new Error('DATABASE_URL_SOURCE (or DATABASE_URL) is required');
  const targets = Object.fromEntries(DBS.map((d) => [d, process.env[`DATABASE_URL_${d}`]]));
  return { source, targets };
}
const strip = (u) => { const x = new URL(u); x.searchParams.delete('schema'); x.searchParams.delete('sslmode'); x.searchParams.delete('connection_limit'); x.searchParams.delete('connect_timeout'); return x.toString(); };
const open = async (u) => { const c = new pg.Client({ connectionString: strip(u) }); await c.connect(); return c; };

async function columns(c, table) {
  const r = await c.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position`, [table]);
  return r.rows.map((x) => x.column_name);
}
async function pkOrder(c, table) {
  const r = await c.query(`select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = $1::regclass and i.indisprimary order by array_position(string_to_array(i.indkey::text, ' ')::int[], a.attnum::int)`, [q(table)]);
  return r.rows.map((x) => x.attname);
}
/** count and an order-independent, additive digest of every row (sum of the first 64 bits of md5 of the row as jsonb), so partitions can be verified as a union. */
async function fingerprint(c, table, where = '') {
  const r = await c.query(`select count(*)::text as c, coalesce(sum((('x' || substr(md5(to_jsonb(t)::text), 1, 16))::bit(64)::bigint)::numeric), 0)::text as d from ${q(table)} t ${where}`);
  return { count: BigInt(r.rows[0].c), digest: BigInt(r.rows[0].d) };
}
async function sums(c, table) {
  const cols = (map.payLedger.sumColumns[table] ?? []);
  if (!cols.length) return null;
  const r = await c.query(`select ${cols.map((x) => `coalesce(sum(${q(x)}), 0)::text as ${q(x)}`).join(', ')} from ${q(table)}`);
  return r.rows[0];
}
const dbOfAggregate = (t) => { const m = map.models[t]; return m && m.db !== 'ALL' ? m.db : 'PLATFORM'; };

async function insertRows(c, table, cols, rows) {
  if (!rows.length) return 0;
  const per = Math.max(1, Math.floor(60000 / cols.length));
  let n = 0;
  for (let i = 0; i < rows.length; i += per) {
    const part = rows.slice(i, i + per); const params = [];
    const values = part.map((r) => `(${cols.map((col) => { params.push(r[col]); return `$${params.length}`; }).join(',')})`).join(',');
    const res = await c.query(`insert into ${q(table)} (${cols.map(q).join(',')}) values ${values} on conflict do nothing`, params);
    n += res.rowCount ?? 0;
  }
  return n;
}

async function copyTable(src, targetFor, table, batch, apply) {
  const cols = await columns(src, table);
  const pk = await pkOrder(src, table);
  const orderBy = pk.length ? `order by ${pk.map(q).join(',')}` : '';
  const out = { copied: 0 };
  for (let off = 0; ; off += batch) {
    const rows = (await src.query(`select * from ${q(table)} ${orderBy} offset ${off} limit ${batch}`)).rows;
    if (!rows.length) break;
    if (!apply) { out.copied += rows.length; continue; }
    const buckets = new Map();
    for (const r of rows) {
      for (const dbName of targetFor(table, r)) { if (!buckets.has(dbName)) buckets.set(dbName, []); buckets.get(dbName).push(r); }
    }
    for (const [dbName, rs] of buckets) out.copied += await insertRows(targetFor.client(dbName), table, cols, rs);
  }
  return out;
}

// Production-class: case-insensitive and alias-complete, for SECRET_ENVIRONMENT and NODE_ENV alike (an unlisted spelling must not slip through to a TRUNCATE).
const PRODUCTION_CLASS = new Set(['pilot', 'prod', 'production', 'prd', 'live']);
const productionClass = (secretEnv) => [secretEnv, process.env.NODE_ENV].some((v) => PRODUCTION_CLASS.has(String(v ?? '').trim().toLowerCase()));

async function main() {
  if (cmd === 'plan') {
    const g = groups();
    for (const name of ORDER) console.log(`${name.padEnd(12)} -> ${g[name].db.padEnd(12)} ${g[name].tables.length} tables${g[name].ledger ? '  (LAST, TEST only, single writer, counts + sums reconciled)' : ''}`);
    console.log(`not moved: ${KERNEL_EMPTY.join(', ')} (new, empty). Source tables are never altered or dropped.`);
    return;
  }
  if (!['run', 'verify', 'rollback'].includes(cmd)) throw new Error(`unknown command ${cmd}`);
  const { source, targets } = connectionUrls();
  const wanted = opt('group', 'all');
  const names = wanted === 'all' ? ORDER : [wanted];
  const g = groups();
  for (const n of names) if (!g[n]) throw new Error(`unknown group ${n}`);
  const apply = flag('apply');
  const env = (process.env.SECRET_ENVIRONMENT ?? '').trim();
  for (const [d, u] of Object.entries(targets)) if (u && urlKey(u) === urlKey(source)) throw new Error(`DATABASE_URL_${d} is the source database: nothing to move (the default single-database setup)`);
  // W598 A-01: rollback TRUNCATEs (CASCADE) target tables of any group, so a production-class environment refuses it for every group, not only pay-ledger.
  if (cmd === 'rollback' && apply && productionClass(env)) throw new Error(`rollback --apply is refused in a production-class environment for every group (SECRET_ENVIRONMENT=${env || 'unset'})`);
  if (names.includes('pay-ledger')) {
    if (!flag('ledger-approved-test-only')) throw new Error('the Pay ledger group needs --ledger-approved-test-only (founder approval of 19 Dec 2026 covers AWS TEST only)');
    if (productionClass(env)) throw new Error(`the Pay ledger group is refused in a production-class environment (SECRET_ENVIRONMENT=${env || 'unset'})`);
  }
  const needDb = new Set(names.flatMap((n) => (g[n].db === 'ALL' ? DBS : [g[n].db])));
  for (const d of needDb) if (!targets[d]) throw new Error(`DATABASE_URL_${d} is required`);
  const src = await open(source);
  const tg = Object.fromEntries(await Promise.all([...needDb].map(async (d) => [d, await open(targets[d])])));
  const report = { command: cmd, apply, at: new Date().toISOString(), groups: {}, ok: true };
  try {
    for (const name of names) {
      const grp = g[name];
      const rows = [];
      if (cmd === 'rollback') {
        if (!apply) { console.log(`[dry-run] would TRUNCATE target tables of ${name}: ${grp.tables.join(', ')}`); continue; }
        for (const t of [...grp.tables].reverse()) for (const d of (grp.db === 'ALL' ? DBS : [grp.db])) await tg[d].query(`truncate table ${q(t)} cascade`);
        console.log(`${name}: target tables truncated; source untouched`);
        continue;
      }
      for (const t of grp.tables) {
        const isPartition = t === KERNEL_PARTITION; const copyAll = KERNEL_COPY_ALL.includes(t);
        const dests = grp.db === 'ALL' ? DBS : [grp.db];
        const targetFor = (table, row) => (isPartition ? [(['PENDING', 'FAILED'].includes(row.status) ? dbOfAggregate(row.aggregateType) : 'PLATFORM')] : copyAll ? DBS : [grp.db]);
        targetFor.client = (d) => tg[d];
        const sCols = await columns(src, t);
        const row = { table: t, sourceDb: 'SOURCE', targetDbs: isPartition ? 'partitioned' : copyAll ? DBS.join('+') : grp.db };
        for (const d of dests) { const tc = await columns(tg[d], t); if ([...tc].sort().join() !== [...sCols].sort().join()) throw new Error(`column mismatch for ${t} in ${d}: source [${sCols.join(',')}] target [${tc.join(',')}]`); }
        if (cmd === 'run') row.copy = await copyTable(src, targetFor, t, Number(opt('batch', 500)), apply);
        const s = await fingerprint(src, t);
        row.source = { count: s.count.toString(), digest: s.digest.toString() };
        if (copyAll) {
          row.targets = {};
          for (const d of DBS) { const f = await fingerprint(tg[d], t); row.targets[d] = { count: f.count.toString(), digest: f.digest.toString() }; }
          row.match = DBS.every((d) => row.targets[d].count === row.source.count && row.targets[d].digest === row.source.digest);
        } else {
          let c = 0n, dg = 0n; row.targets = {};
          for (const d of (isPartition ? DBS : [grp.db])) { const f = await fingerprint(tg[d], t); row.targets[d] = { count: f.count.toString(), digest: f.digest.toString() }; c += f.count; dg += f.digest; }
          row.match = c === s.count && dg === s.digest;
        }
        if (grp.ledger) {
          const before = await sums(src, t); const after = await sums(tg[grp.db], t);
          if (before) { row.sums = { source: before, target: after }; row.sumsMatch = JSON.stringify(before) === JSON.stringify(after); }
        }
        rows.push(row);
      }
      const bad = rows.filter((r) => !r.match || r.sumsMatch === false);
      report.groups[name] = { db: grp.db, tables: rows.length, rows: rows.reduce((a, r) => a + Number(r.source.count), 0), mismatches: bad.map((r) => r.table), detail: rows };
      if (grp.ledger) {
        // LedgerEntry sanity: reported, never enforced or changed
        const le = tg.PLATFORM && (await tg.PLATFORM.query(`select coalesce(sum("debitMinor"),0)::text d, coalesce(sum("creditMinor"),0)::text c from "LedgerEntry"`)).rows[0];
        report.groups[name].ledgerEntryDebitCredit = le;
      }
      if (cmd === 'run' && !apply) console.log(`${name}: dry-run, ${report.groups[name].rows} source rows in ${rows.length} tables would be copied (target comparison below reflects the current target state)`);
      console.log(`${name}: ${rows.length} tables, ${report.groups[name].rows} source rows, ${bad.length} mismatching${bad.length ? ': ' + bad.map((r) => r.table).slice(0, 8).join(', ') : ''}`);
      if (apply || cmd === 'verify') { if (bad.length) report.ok = false; }
      if (cmd === 'run' && apply && bad.length) { console.error(`${name}: verification failed; stopping before the next group (target data can be rolled back with the rollback command)`); break; }
    }
  } finally {
    await src.end(); await Promise.all(Object.values(tg).map((c) => c.end()));
  }
  const file = opt('report');
  if (file) writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
  process.exit(report.ok ? 0 : 1);
}
main().catch((e) => { console.error(`data-split-backfill: ${e.message}`); process.exit(2); });
