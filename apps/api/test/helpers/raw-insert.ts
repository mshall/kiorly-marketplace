import type { TestCtx } from '../harness';

type Col = { column_name: string; data_type: string; udt_name: string };
let n = 0;
/** Inserts one row with every NOT NULL column without a default filled (text unique per call, numbers 1, timestamps now, json {}, arrays {}); `extra` overrides columns. For migration tests only. */
export async function rawInsert(c: TestCtx, table: string, extra: Record<string, string | number | null> = {}) {
  const cols = await c.prisma.$queryRawUnsafe<Col[]>(`SELECT column_name, data_type, udt_name FROM information_schema.columns WHERE table_name = $1 AND ((is_nullable = 'NO' AND column_default IS NULL) OR column_name = ANY($2::text[]))`, table, Object.keys(extra));
  const names: string[] = [], vals: string[] = [];
  for (const col of cols) {
    const o = extra[col.column_name];
    const v = o !== undefined ? (o === null ? 'NULL' : typeof o === 'number' ? String(o) : `'${o.replace(/'/g, "''")}'`)
      : col.data_type === 'ARRAY' ? `'{}'` : /int|numeric|bigint|double|real/.test(col.data_type) ? '1'
      : /timestamp|date/.test(col.data_type) ? 'now()' : col.data_type === 'jsonb' ? `'{}'::jsonb` : col.data_type === 'boolean' ? 'false' : `'v${++n}_${col.column_name}'`;
    names.push(`"${col.column_name}"`); vals.push(v);
  }
  await c.prisma.$executeRawUnsafe(`INSERT INTO "${table}" (${names.join(',')}) VALUES (${vals.join(',')})`);
}
