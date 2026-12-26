#!/usr/bin/env node
// V4.3 section 96: backup and restore drill on a throwaway LOCAL database with synthetic rows. Measures; asserts nothing about production.
//   node scripts/dr-drill.mjs [rows]            (DRILL_ADMIN_URL defaults to the local test PostgreSQL)
// What it does not cover: point-in-time recovery, managed-service snapshots, queue or disk failures, application cut-over.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const rows = Number(process.argv[2] ?? 200_000);
const admin = new URL(process.env.DRILL_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5433/postgres');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(admin.hostname)) throw new Error('the drill only runs against a local database');
const url = (db) => Object.assign(new URL(admin), { pathname: `/${db}` }).toString();
const stamp = `${process.pid}_${Date.now().toString(36)}`;
const [src, dst] = [`drill_src_${stamp}`, `drill_dst_${stamp}`];
const dir = mkdtempSync(join(tmpdir(), 'kx-drill-'));
const dump = join(dir, 'backup.dump');

const query = async (db, sql) => { const c = new pg.Client({ connectionString: url(db) }); await c.connect(); try { return (await c.query(sql)).rows; } finally { await c.end(); } };
const timed = async (fn) => { const t = performance.now(); await fn(); return +((performance.now() - t) / 1000).toFixed(2); };
/** Row count and content hash of every table: the restore must reproduce both. */
const fingerprint = async (db) => {
  const tables = await query(db, `SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`);
  const out = {};
  for (const { tablename } of tables) {
    const [r] = await query(db, `SELECT count(*)::int AS n, COALESCE(sum(hashtextextended(t::text, 0)::numeric), 0)::text AS h FROM "${tablename}" t`);
    out[tablename] = `${r.n}:${r.h}`;
  }
  return out;
};

try {
  await query('postgres', `CREATE DATABASE "${src}"`);
  execFileSync('npx', ['prisma7', 'migrate', 'deploy'], { cwd: new URL('../apps/api/', import.meta.url), env: { ...process.env, DATABASE_URL: url(src) }, stdio: 'ignore' });
  const write = (from, to) => query(src, `INSERT INTO "AuditLog" ("id","actor","action","resource","createdAt") SELECT 'drill_'||g, 'synthetic', 'drill.write', 'Drill', now() FROM generate_series(${from}, ${to}) g`);
  await write(1, rows);
  const atBackup = await fingerprint(src);
  const backupSeconds = await timed(() => execFileSync('pg_dump', ['-Fc', '--no-owner', '-f', dump, url(src)]));
  // Work done after the backup and before the failure: with dump-based backups this is what is lost (the recovery point).
  await write(rows + 1, rows + 1000);
  await query('postgres', `DROP DATABASE "${src}" WITH (FORCE)`);
  const restoreSeconds = await timed(async () => {
    await query('postgres', `CREATE DATABASE "${dst}"`);
    execFileSync('pg_restore', ['--no-owner', '--exit-on-error', '-d', url(dst), dump]);
  });
  const restored = await fingerprint(dst);
  const different = Object.keys({ ...atBackup, ...restored }).filter((t) => atBackup[t] !== restored[t]);
  const [{ n }] = await query(dst, `SELECT count(*)::int AS n FROM "AuditLog" WHERE "action"='drill.write'`);
  console.log(JSON.stringify({ syntheticRows: rows, tables: Object.keys(restored).length, backupBytes: statSync(dump).size, backupSeconds, restoreSeconds, tablesDifferingFromBackup: different, rowsWrittenAfterBackupAndLost: rows + 1000 - n }, null, 2));
  if (different.length) process.exitCode = 1;
} finally {
  for (const db of [src, dst]) await query('postgres', `DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
}
