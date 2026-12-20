// Synthetic rows for a REHEARSAL of the backfill (Docs/DATA_SEPARATION_PLAN.md section 6): a few made-up rows in every table of a throw-away copy of the schema.
// Never real data: values are generated from the column name and type only. Refuses any host that is not local unless DATA_SPLIT_SYNTHETIC_ALLOWED=true (AWS TEST scratch database).
//   DATABASE_URL_SOURCE=postgresql://.../scratch node scripts/data-split-rehearsal-seed.mjs [--rows 5]
import pg from 'pg';

const url = process.env.DATABASE_URL_SOURCE ?? process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL_SOURCE is required'); process.exit(2); }
const host = new URL(url).hostname;
if (!['127.0.0.1', 'localhost', '::1'].includes(host) && process.env.DATA_SPLIT_SYNTHETIC_ALLOWED !== 'true') { console.error(`refusing to seed synthetic rows into ${host}`); process.exit(2); }
if (['pilot', 'prod'].includes((process.env.SECRET_ENVIRONMENT ?? '').trim())) { console.error('refused: production-class environment'); process.exit(2); }
const rows = Number(process.argv.includes('--rows') ? process.argv[process.argv.indexOf('--rows') + 1] : 5);
const u = new URL(url);
for (const k of ['schema', 'sslmode', 'connection_limit', 'connect_timeout']) u.searchParams.delete(k);
const c = new pg.Client({ connectionString: u.toString() });
await c.connect();
const q = (s) => `"${s.replace(/"/g, '""')}"`;
const tables = (await c.query(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name <> '_prisma_migrations' order by 1`)).rows.map((r) => r.table_name);
await c.query('set session_replication_role = replica'); // insertion order does not matter; foreign key VALUES are made consistent below
const fk = new Map();
for (const r of (await c.query(`select kcu.table_name as t, kcu.column_name as col, ccu.table_name as pt, ccu.column_name as pcol from information_schema.table_constraints tc join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'`)).rows) fk.set(`${r.t}.${r.col}`, r);
const colType = new Map();
for (const r of (await c.query(`select table_name as t, column_name as col, data_type from information_schema.columns where table_schema = 'public'`)).rows) colType.set(`${r.t}.${r.col}`, r.data_type);
let inserted = 0;
const empty = [];
for (const t of tables) {
  const cols = (await c.query(`select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position`, [t])).rows;
  const pk = new Set((await c.query(`select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = $1::regclass and i.indisprimary`, [q(t)])).rows.map((r) => r.attname));
  const need = cols.filter((x) => pk.has(x.column_name) || (x.is_nullable === 'NO' && !x.column_default));
  const value = (col, i, owner = t) => {
    const n = col.column_name;
    const ref = fk.get(`${owner}.${n}`);
    if (ref && owner === t) return value({ column_name: ref.pcol, data_type: colType.get(`${ref.pt}.${ref.pcol}`) ?? col.data_type }, i, ref.pt);
    switch (col.data_type) {
      case 'integer': case 'smallint': case 'bigint': return /Minor$/.test(n) ? 1000 * i : i;
      case 'numeric': case 'double precision': case 'real': return i + 0.5;
      case 'boolean': return false;
      case 'timestamp without time zone': case 'timestamp with time zone': return new Date(Date.UTC(2026, 0, 1 + i)).toISOString();
      case 'date': return `2026-01-${String(1 + i).padStart(2, '0')}`;
      case 'jsonb': case 'json': return '{}';
      case 'ARRAY': return '{}';
      case 'bytea': return Buffer.from([i]);
      case 'uuid': return `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      default: return `${owner}:${n}:${i}`;
    }
  };
  const names = need.map((x) => x.column_name);
  let ok = 0;
  for (let i = 1; i <= rows; i++) {
    const vals = need.map((x) => value(x, i));
    if (t === 'OutboxEvent') {
      vals[names.indexOf('status')] = i % 2 ? 'PENDING' : 'SENT';
      vals[names.indexOf('aggregateType')] = ['Provider', 'BookingIntent', 'Review', 'PaymentIntent', 'Unknown'][i % 5];
    }
    try {
      await c.query(`insert into ${q(t)} (${names.map(q).join(',')}) values (${names.map((_, k) => `$${k + 1}`).join(',')}) on conflict do nothing`, vals);
      ok++;
    } catch (e) {
      if (i === 1) empty.push(`${t}: ${e.message.slice(0, 80)}`);
      break;
    }
  }
  inserted += ok;
}
// rows whose parent could not be created (CHECK constraints reject some made-up parents) are removed again, so the synthetic set is foreign-key consistent
let orphans = 0;
for (let pass = 0; pass < 20; pass++) {
  let n = 0;
  for (const r of fk.values()) n += (await c.query(`delete from ${q(r.t)} ch where ch.${q(r.col)} is not null and not exists (select 1 from ${q(r.pt)} p where p.${q(r.pcol)} = ch.${q(r.col)})`)).rowCount ?? 0;
  orphans += n;
  if (!n) break;
}
console.log(`orphan rows removed: ${orphans}`);
console.log(`synthetic rows inserted: ${inserted} in ${tables.length} tables; tables left empty: ${empty.length}`);
for (const s of empty.slice(0, 10)) console.log(`  ${s}`);
await c.end();
