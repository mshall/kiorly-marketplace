#!/usr/bin/env node
// AH-C2 Q-032, test T10 (design AH_C2_ASSISTANT_CLUSTER_MARKETPLACE_DESIGN_2026-12-28.md section 8): do the growth retention and erasure SQL functions work on an
// owned-only MARKETPLACE database? Offline only: one SCRATCH postgres:16 container, no published port (every statement goes through `docker exec psql`), fixture rows only,
// removed in `finally` and on SIGINT/SIGTERM. Nothing else is reached: no TEST, LIVE or AWS host, no real data.
//
//   node scripts/ah-c2/growth-sql-execution.scratch.mjs [--out <report.json>] [--keep-container]
//
// Install: the committed MARKETPLACE baseline pair (apps/api/prisma/split/baseline/marketplace/migrations), which already holds the 7 Assistant* tables (Q-032 phase 1).
// Contract checked (the P-2 target; the audit write moves from AuditLog to one OutboxEvent per audit row, type xdb.audit.recorded.v1):
//   A purge   growth_purge_expired_v2 commits, deletes the expired session, turn and old tool call, keeps the control rows, writes 2 audit events (purge_expired + v2), no AuditLog row
//   B erase   growth_erase_subject(sub) commits, deletes the subject's session with its turn and tool call (cascade), keeps the control rows, writes 1 audit event, no AuditLog row
//   C abort   an injected OutboxEvent insert failure aborts growth_purge_expired_v2 with that error and rolls the whole call back (every fixture row stays, no event stays)
// Every call is recorded with its SQLSTATE and message and the row counts before and after, so a failing run still MEASURES what the function does today.
// Exit codes: 0 contract met, 1 contract not met (report written; expected until P-2 lands), 2 harness error, 3 prerequisites missing (docker).
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
export const BASELINE_DIR = join(REPO_ROOT, 'apps', 'api', 'prisma', 'split', 'baseline', 'marketplace', 'migrations');
export const IMAGE = 'postgres:16';
export const AUDIT_EVENT = 'xdb.audit.recorded.v1';
const DB = 't10';
const INJECTED = 'T10 injected outbox failure';

export const FIXTURE_SQL = `
DELETE FROM "AssistantToolCall" WHERE "id" LIKE 't10-%';
DELETE FROM "AssistantTurn" WHERE "id" LIKE 't10-%';
DELETE FROM "AssistantSession" WHERE "id" LIKE 't10-%';
DELETE FROM "OutboxEvent" WHERE "type" = '${AUDIT_EVENT}';
INSERT INTO "AssistantSession" ("id", "channelConversationId", "sub", "phoneHash", "expiresAt") VALUES
  ('t10-s-exp', 't10-conv-exp', NULL, 't10-ph-1', now() - interval '2 days'),
  ('t10-s-sub', 't10-conv-sub', 't10-sub-1', 't10-ph-2', now() + interval '1 day'),
  ('t10-s-keep', 't10-conv-keep', 't10-sub-2', 't10-ph-3', now() + interval '1 day');
INSERT INTO "AssistantTurn" ("id", "sessionId", "seq", "direction", "purgeAfter") VALUES
  ('t10-t-exp', 't10-s-exp', 1, 'IN', now() - interval '1 day'),
  ('t10-t-sub', 't10-s-sub', 1, 'IN', now() + interval '30 days'),
  ('t10-t-keep', 't10-s-keep', 1, 'IN', now() + interval '30 days');
INSERT INTO "AssistantToolCall" ("id", "turnId", "tool", "resultKind", "createdAt") VALUES
  ('t10-tc-exp', 't10-t-exp', 'get_slots', 'OK', now() - interval '13 months'),
  ('t10-tc-sub', 't10-t-sub', 'get_slots', 'OK', now()),
  ('t10-tc-keep', 't10-t-keep', 'get_slots', 'OK', now());
`;

export const COUNT_SQL = `SELECT json_build_object(
  'sessions', (SELECT coalesce(json_agg("id" ORDER BY "id"), '[]') FROM "AssistantSession" WHERE "id" LIKE 't10-%'),
  'turns', (SELECT coalesce(json_agg("id" ORDER BY "id"), '[]') FROM "AssistantTurn" WHERE "id" LIKE 't10-%'),
  'toolCalls', (SELECT coalesce(json_agg("id" ORDER BY "id"), '[]') FROM "AssistantToolCall" WHERE "id" LIKE 't10-%'),
  'auditEvents', (SELECT count(*) FROM "OutboxEvent" WHERE "type" = '${AUDIT_EVENT}'),
  'auditLogTable', to_regclass('public."AuditLog"') IS NOT NULL)`;

const ALL = { sessions: ['t10-s-exp', 't10-s-keep', 't10-s-sub'], turns: ['t10-t-exp', 't10-t-keep', 't10-t-sub'], toolCalls: ['t10-tc-exp', 't10-tc-keep', 't10-tc-sub'] };

/** The contract of section 8 T10 over one measured scenario; pure, so the judge is testable without a database. */
export function judge(kind, m) {
  const left = (k, ids) => ids.filter((id) => m.after[k].includes(id));
  const auditLogRows = m.after.auditLogTable ? m.after.auditLogRows ?? 0 : 0;
  if (kind === 'purge') return [
    { id: 'A1 the call commits', ok: m.call.ok, measured: m.call.ok ? 'committed' : `${m.call.sqlstate} ${m.call.message}` },
    { id: 'A2 expired session, turn and old tool call deleted', ok: left('sessions', ['t10-s-exp']).length + left('turns', ['t10-t-exp']).length + left('toolCalls', ['t10-tc-exp']).length === 0, measured: m.after },
    { id: 'A2b control rows kept', ok: ['t10-s-keep', 't10-s-sub'].every((id) => m.after.sessions.includes(id)) && ['t10-tc-keep', 't10-tc-sub'].every((id) => m.after.toolCalls.includes(id)), measured: m.after },
    { id: 'A3 two audit events (purge_expired and v2)', ok: m.after.auditEvents === 2, measured: m.after.auditEvents },
    { id: 'A4 no AuditLog row', ok: auditLogRows === 0, measured: { auditLogTable: m.after.auditLogTable, auditLogRows } },
  ];
  if (kind === 'erase') return [
    { id: 'B1 the call commits', ok: m.call.ok, measured: m.call.ok ? 'committed' : `${m.call.sqlstate} ${m.call.message}` },
    { id: 'B2 subject session, turn and tool call deleted (cascade)', ok: !m.after.sessions.includes('t10-s-sub') && !m.after.turns.includes('t10-t-sub') && !m.after.toolCalls.includes('t10-tc-sub'), measured: m.after },
    { id: 'B2b other subject kept', ok: m.after.sessions.includes('t10-s-keep') && m.after.toolCalls.includes('t10-tc-keep'), measured: m.after },
    { id: 'B3 one audit event', ok: m.after.auditEvents === 1, measured: m.after.auditEvents },
    { id: 'B4 no AuditLog row', ok: auditLogRows === 0, measured: { auditLogTable: m.after.auditLogTable, auditLogRows } },
  ];
  return [
    { id: 'C1 the injected outbox failure aborts the call', ok: !m.call.ok && String(m.call.message).includes(INJECTED), measured: m.call.ok ? 'committed' : `${m.call.sqlstate} ${m.call.message}` },
    { id: 'C2 the whole call rolls back (every fixture row stays)', ok: ['sessions', 'turns', 'toolCalls'].every((k) => ALL[k].every((id) => m.after[k].includes(id))), measured: m.after },
    { id: 'C3 no audit event stays', ok: m.after.auditEvents === 0, measured: m.after.auditEvents },
  ];
}

function defaultDeps() {
  return {
    sh: (cmd, args, input) => execFileSync(cmd, args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 << 20 }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (s) => console.log(s),
  };
}

export async function main(argv = process.argv.slice(2), deps = defaultDeps()) {
  const opts = { out: join(tmpdir(), `growth-sql-execution-${process.pid}.json`), keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') opts.out = resolve(argv[++i]); else if (argv[i] === '--keep-container') opts.keep = true; else { deps.log(`unknown argument ${argv[i]}`); return 2; }
  }
  try { deps.sh('docker', ['version', '--format', '{{.Server.Version}}']); } catch { deps.log('UNVERIFIED: docker is not available'); return 3; }
  const name = `q032-t10-${process.pid}-${Date.now().toString(36)}`;
  const report = { test: 'T10', design: 'AH_C2_ASSISTANT_CLUSTER_MARKETPLACE_DESIGN_2026-12-28.md section 8', image: IMAGE, container: name, labels: ['UNVERIFIED'], scenarios: {} };
  let started = false;
  const cleanup = () => { if (started && !opts.keep) { try { deps.sh('docker', ['rm', '-f', name]); } catch { /* already gone */ } started = false; } };
  const onSignal = () => { cleanup(); process.exit(130); };
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, onSignal);
  const psql = (sql, db = DB) => deps.sh('docker', ['exec', '-i', name, 'psql', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At', '-U', 'postgres', '-d', db, '-f', '-'], sql);
  const call = (sql) => {
    try { psql(`\\set VERBOSITY verbose\n${sql}`); return { ok: true }; } catch (e) {
      const err = String(e.stderr ?? e.message ?? e);
      const m = err.match(/ERROR:\s+([0-9A-Z]{5}):\s+([^\n]+)/);
      return { ok: false, sqlstate: m?.[1] ?? null, message: m?.[2] ?? err.slice(0, 300) };
    }
  };
  const counts = () => {
    const c = JSON.parse(psql(`${COUNT_SQL};`).trim());
    if (c.auditLogTable) c.auditLogRows = Number(psql('SELECT count(*) FROM "AuditLog";').trim());
    return c;
  };
  try {
    deps.sh('docker', ['run', '-d', '--rm', '--name', name, '-e', `POSTGRES_PASSWORD=${randomBytes(12).toString('hex')}`, IMAGE]);
    started = true;
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      const logs = (() => { try { return deps.sh('sh', ['-c', `docker logs ${name} 2>&1`]); } catch { return ''; } })();
      if (logs.includes('PostgreSQL init process complete')) { try { psql('SELECT 1;', 'postgres'); ready = true; } catch { /* still starting */ } }
      if (!ready) await deps.sleep(500);
    }
    if (!ready) throw new Error('scratch postgres did not become ready');
    psql(`CREATE DATABASE ${DB};`, 'postgres');
    const dirs = readdirSync(BASELINE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    for (const d of dirs) psql(readFileSync(join(BASELINE_DIR, d, 'migration.sql'), 'utf8'));
    report.install = { baselineDirs: dirs };

    const scenario = (kind, sql, setup = '') => {
      psql(FIXTURE_SQL + setup);
      const before = counts();
      const res = call(sql);
      const m = { call: res, before, after: counts() };
      report.scenarios[kind] = { sql, ...m, checks: judge(kind, m) };
    };
    scenario('purge', 'SELECT growth_purge_expired_v2(now());');
    scenario('erase', "SELECT growth_erase_subject('t10-sub-1');");
    scenario('abort', 'SELECT growth_purge_expired_v2(now());',
      `CREATE OR REPLACE FUNCTION t10_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '${INJECTED}'; END $$;
       DROP TRIGGER IF EXISTS t10_fail_outbox ON "OutboxEvent"; CREATE TRIGGER t10_fail_outbox BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION t10_fail_outbox();`);
    psql('DROP TRIGGER IF EXISTS t10_fail_outbox ON "OutboxEvent"; DROP FUNCTION IF EXISTS t10_fail_outbox();');
    report.labels = ['MEASURED-SCRATCH'];
  } catch (e) {
    report.error = String(e.stderr ?? e.message ?? e).slice(0, 600);
  } finally {
    for (const s of ['SIGINT', 'SIGTERM']) process.removeListener(s, onSignal);
    cleanup();
    report.cleanup = { containerRemoved: !opts.keep };
    writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`);
  }
  const checks = Object.values(report.scenarios).flatMap((s) => s.checks);
  for (const c of checks) deps.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.id}${c.ok ? '' : `: ${typeof c.measured === 'string' ? c.measured : JSON.stringify(c.measured)}`}`);
  deps.log(`T10 report: ${opts.out}`);
  if (report.error) { deps.log(`harness error: ${report.error}`); return 2; }
  return checks.length > 0 && checks.every((c) => c.ok) ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(String(e.message ?? e)); process.exitCode = 2; });
}
