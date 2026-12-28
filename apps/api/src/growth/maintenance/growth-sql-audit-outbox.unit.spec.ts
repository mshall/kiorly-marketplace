import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIT_ACTOR_AGGREGATE_ID, AUDIT_ACTOR_ROW_COLUMNS, AUDIT_AGGREGATE_TYPE, AUDIT_EVENT_VERSION, AUDIT_RECORDED_EVENT, auditDedupeKey } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { encodeTargets } from '@kiorly/platform/outbox/outbox-public';
import { MARKETPLACE_AUDIT_OWNER_DB, MARKETPLACE_AUDIT_PROFILE, MARKETPLACE_AUDIT_SOURCE_DB } from '../../marketplace-audit/marketplace-audit-public';
import { TOUCH_QUARANTINE_ACTION } from '../fraud/quarantine';
import { GrowthMaintenanceService } from './growth-maintenance.service';

/**
 * AH-C2 P12-26 (AuditLog C1, coordinator option B on W834): the three growth SQL functions write their audit event as one `OutboxEvent` per audit row when the
 * transaction-local setting `kx.audit_outbox_mode` is `outbox`, and keep the original `INSERT INTO "AuditLog"` byte for byte otherwise (mode off, the default).
 * Static: reads the committed SQL, no database. Execution is covered by `test/growth-touch-quarantine.int.spec.ts` and the T10 scratch run.
 */
const API = join(__dirname, '../../..');
const LEGACY = join(API, 'prisma/migrations');
const SPLIT_MP = join(API, 'prisma/split/marketplace/migrations');
const SPLIT_PLATFORM = join(API, 'prisma/split/platform/migrations');
const SUPPLEMENTS = {
  marketplace: join(API, 'prisma/split/baseline/marketplace/migrations/00000000000001_baseline_supplement/migration.sql'),
  platform: join(API, 'prisma/split/baseline/platform/migrations/00000000000002_baseline_supplement/migration.sql'),
};
const NAME = '_p12_26_growth_sql_outbox';
const read = (p: string) => readFileSync(p, 'utf8');
const migrationDirs = (dir: string) => readdirSync(dir).filter((n) => /^\d{14}_/.test(n) && existsSync(join(dir, n, 'migration.sql'))).sort();
const find = (dir: string) => {
  const d = migrationDirs(dir).find((n) => n.endsWith(NAME));
  if (!d) throw new Error(`P12-26 migration *${NAME} not found in ${dir.slice(API.length + 1)}`);
  return d;
};

const FUNCS = [
  { name: 'growth_erase_subject', action: 'growth.erase_subject', resource: 'GrowthSubject', resourceId: "encode(sha256(convert_to(p_sub, 'UTF8')), 'hex')" },
  { name: 'growth_purge_expired', action: 'growth.purge_expired', resource: 'GrowthRetention', resourceId: 'NULL' },
  { name: 'growth_purge_expired_v2', action: 'growth.purge_expired_v2', resource: 'GrowthRetention', resourceId: 'NULL' },
] as const;
const scaffold = (f: (typeof FUNCS)[number]) => ({
  open: "  IF growth_audit_outbox_mode() = 'outbox' THEN",
  outbox: `    PERFORM growth_audit_outbox_record('system:growth', '${f.action}', '${f.resource}', ${f.resourceId}, v_result);`,
  otherwise: '  ELSE',
  close: '  END IF;',
});

/** Every `CREATE OR REPLACE FUNCTION <name>(` in a SQL text: the header up to `AS $tag$` and the body between the dollar quotes (legacy `$$` or pg_get_functiondef `$function$`). */
export function functionDefs(sql: string, name: string): Array<{ header: string; body: string }> {
  const re = new RegExp(`CREATE OR REPLACE FUNCTION (?:public\\.)?${name}\\(([\\s\\S]*?)\\bAS \\$(\\w*)\\$([\\s\\S]*?)\\$\\2\\$;`, 'g');
  return [...sql.matchAll(re)].map((m) => ({ header: m[1]!, body: m[3]! }));
}
const only = (sql: string, name: string, where: string) => {
  const d = functionDefs(sql, name);
  if (d.length !== 1) throw new Error(`${where}: expected exactly one definition of ${name}, found ${d.length}`);
  return d[0]!;
};
/** The body of `name` as the latest legacy migration BEFORE P12-26 defines it (the behaviour of mode off). */
const previousBody = (name: string) => {
  const dirs = migrationDirs(LEGACY);
  const cut = dirs.findIndex((n) => n.endsWith(NAME));
  for (const d of (cut < 0 ? dirs : dirs.slice(0, cut)).reverse()) { const defs = functionDefs(read(join(LEGACY, d, 'migration.sql')), name); if (defs.length) return { dir: d, ...defs[defs.length - 1]! }; }
  throw new Error(`no earlier definition of ${name}`);
};
/**
 * Remove the four scaffold lines (the IF, PERFORM and ELSE lines each exactly once and consecutive, the END IF right after the unchanged two-line AuditLog insert);
 * what is left must be the previous body. `  END IF;` also closes earlier blocks of the body, so its position is fixed, not searched.
 */
const unwrap = (body: string, f: (typeof FUNCS)[number]) => {
  const s = scaffold(f); const lines = body.split('\n');
  const at = [s.open, s.outbox, s.otherwise].map((l) => { const i = lines.indexOf(l); if (i < 0 || lines.lastIndexOf(l) !== i) throw new Error(`${f.name}: scaffold line missing or repeated: ${l.trim()}`); return i; });
  if (!(at[0]! + 1 === at[1] && at[1]! + 1 === at[2])) throw new Error(`${f.name}: scaffold lines out of order`);
  const wrapped = lines.slice(at[2]! + 1, at[2]! + 3);
  if (!(/^ {2}INSERT\sINTO\s"AuditLog" /.test(wrapped[0] ?? '') && (wrapped[1] ?? '').startsWith('  VALUES ('))) throw new Error(`${f.name}: the ELSE branch must hold exactly the original two-line AuditLog insert`);
  if (lines[at[2]! + 3] !== s.close) throw new Error(`${f.name}: END IF must follow the two-line insert`);
  const drop = [...at, at[2]! + 3];
  return lines.filter((_l, i) => !drop.includes(i)).join('\n');
};
const stripBodies = (sql: string) => sql.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, '$$$$').replace(/--[^\n]*/g, '');

describe('P12-26 legacy migration: the three functions keep the AuditLog insert in mode off and write OutboxEvent in mode outbox', () => {
  const sql = () => read(join(LEGACY, find(LEGACY), 'migration.sql'));

  it.each(FUNCS)('$name: header unchanged and the body minus the four scaffold lines is byte-identical to the previous definition (mode off = today)', (f) => {
    const prev = previousBody(f.name);
    const next = only(sql(), f.name, 'P12-26 migration');
    expect(next.header).toBe(prev.header);
    expect(unwrap(next.body, f)).toBe(prev.body);
  });

  it.each(FUNCS)('$name: the outbox branch is one helper call with the old action, resource and resource id, and names no AuditLog table', (f) => {
    const body = only(sql(), f.name, 'P12-26 migration').body;
    const s = scaffold(f);
    const branch = body.slice(body.indexOf(s.open), body.indexOf(s.otherwise));
    expect(branch).toBe(`${s.open}\n${s.outbox}\n`);
    expect(branch).not.toMatch(/"AuditLog"/);
    expect(body).not.toMatch(/\bEXCEPTION\s+WHEN\b/i); // never catches: an outbox insert failure aborts the call and rolls the erase or purge back
  });

  it('growth_purge_expired_v2 still calls growth_purge_expired first: one retention run stays two audit events (PENDING_LEGAL row AH-C2-P12-19-PURGE-ROW-MERGE keeps both)', () => {
    const body = only(sql(), 'growth_purge_expired_v2', 'P12-26 migration').body;
    expect(body).toContain('v_base := growth_purge_expired(p_now, p_linked_months, p_unlinked_months);');
  });

  it('the mode helper reads only the transaction setting kx.audit_outbox_mode: unset, empty and off mean off, outbox means outbox, anything else raises', () => {
    const m = only(sql(), 'growth_audit_outbox_mode', 'P12-26 migration');
    expect(m.header).toMatch(/^\)\s*RETURNS text\b/);
    expect(m.body).toContain("current_setting('kx.audit_outbox_mode', true)");
    expect(m.body).toMatch(/IF v = '' OR v = 'off' THEN RETURN 'off'; END IF;/);
    expect(m.body).toMatch(/IF v = 'outbox' THEN RETURN 'outbox'; END IF;/);
    expect(m.body).toMatch(/RAISE EXCEPTION 'kx\.audit_outbox_mode must be "off" or "outbox"/);
    expect(m.body).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });

  it('the record helper writes exactly one OutboxEvent with the withAuditOutbox actor-profile envelope (same constants as the TypeScript extension) and never touches AuditLog', () => {
    const r = only(sql(), 'growth_audit_outbox_record', 'P12-26 migration');
    expect(r.header).toMatch(/^p_actor text, p_action text, p_resource text, p_resource_id text, p_metadata jsonb\)\s*RETURNS text\b/);
    const b = r.body;
    expect(b.match(/\bINSERT INTO\b/g)).toHaveLength(1);
    expect(b).toContain('INSERT INTO "OutboxEvent" ("id", "type", "aggregateType", "aggregateId", "target", "payload", "dedupeKey")');
    expect(b).not.toMatch(/"AuditLog"|\bUPDATE\b|\bDELETE\b|\bEXCEPTION\s+WHEN\b|ON CONFLICT/i);
    expect(MARKETPLACE_AUDIT_PROFILE).toBe('actor');
    expect(b).toContain(`'${AUDIT_RECORDED_EVENT}', '${AUDIT_AGGREGATE_TYPE}', '${AUDIT_ACTOR_AGGREGATE_ID}', '${encodeTargets([MARKETPLACE_AUDIT_OWNER_DB])}'`);
    expect(b).toContain(`jsonb_build_object('sourceDb', '${MARKETPLACE_AUDIT_SOURCE_DB}', 'targets', jsonb_build_array('${MARKETPLACE_AUDIT_OWNER_DB}'), 'data',`);
    expect(b).toContain(`jsonb_build_object('v', ${AUDIT_EVENT_VERSION}, 'profile', '${MARKETPLACE_AUDIT_PROFILE}', 'row',`);
    const rowAt = b.search(/'row',\s*jsonb_build_object\(/);
    expect(rowAt).toBeGreaterThan(0);
    const row = b.slice(rowAt);
    expect([...row.slice(0, row.indexOf(')))')).matchAll(/'(\w+)',\s/g)].map((x) => x[1]).slice(1)).toEqual([...AUDIT_ACTOR_ROW_COLUMNS]);
    expect(b).toContain(`'${auditDedupeKey('')}' || v_id`);
    expect(b).toContain(`to_char(v_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`); // canonical toISOString(): parseAuditEvent requires the exact round trip
    expect(b).toContain("v_at timestamp(3) := (now() AT TIME ZONE 'UTC')::timestamp(3);");
  });
});

describe('P12-26 split MARKETPLACE incremental migration and the generated baselines carry the same definitions', () => {
  const legacy = () => read(join(LEGACY, find(LEGACY), 'migration.sql'));
  const split = () => read(join(SPLIT_MP, find(SPLIT_MP), 'migration.sql'));
  const NAMES = ['growth_audit_outbox_mode', 'growth_audit_outbox_record', ...FUNCS.map((f) => f.name)];

  it('the split migration creates GrowthTouchQuarantine and repeats every function definition of the legacy migration byte for byte', () => {
    expect(split()).toMatch(/CREATE TABLE "GrowthTouchQuarantine" \(\n {4}"touchId" TEXT NOT NULL,/);
    expect(split()).toContain('CONSTRAINT "GrowthTouchQuarantine_pkey" PRIMARY KEY ("touchId")');
    for (const n of NAMES) expect({ n, def: only(split(), n, 'split migration') }).toEqual({ n, def: only(legacy(), n, 'legacy migration') });
  });

  it.each(Object.entries(SUPPLEMENTS))('the regenerated %s baseline supplement holds the new bodies; mode off there is still the previous body byte for byte', (_db, file) => {
    const sup = read(file);
    for (const f of FUNCS) expect({ f: f.name, off: unwrap(only(sup, f.name, file).body, f) }).toEqual({ f: f.name, off: previousBody(f.name).body });
    for (const n of ['growth_audit_outbox_mode', 'growth_audit_outbox_record']) expect(only(sup, n, file).body).toBe(only(legacy(), n, 'legacy migration').body);
  });

  it('no PLATFORM incremental migration touches the P12-26 objects (T8 style; the directory must exist so a wrong path fails)', () => {
    expect(existsSync(SPLIT_PLATFORM)).toBe(true);
    for (const d of migrationDirs(SPLIT_PLATFORM)) expect({ d, hit: /GrowthTouchQuarantine|growth_audit_outbox|growth_erase_subject|growth_purge_expired/.test(read(join(SPLIT_PLATFORM, d, 'migration.sql'))) }).toEqual({ d, hit: false });
  });
});

describe('P12-26 migrations are additive only (no DROP, no data loss) and the backfill is idempotent with a count check', () => {
  const files = () => [join(LEGACY, find(LEGACY), 'migration.sql'), join(SPLIT_MP, find(SPLIT_MP), 'migration.sql')];

  it('outside function bodies: no DROP, TRUNCATE, DELETE, UPDATE or ALTER; the only tables created or written are GrowthTouchQuarantine', () => {
    for (const f of files()) {
      const top = stripBodies(read(f));
      expect({ f, bad: top.match(/\b(DROP|TRUNCATE|DELETE|UPDATE|ALTER)\b/gi) }).toEqual({ f, bad: null });
      for (const m of top.matchAll(/\b(CREATE TABLE|CREATE (?:UNIQUE )?INDEX \S+ ON|INSERT INTO)\s+"?(\w+)"?/gi)) expect({ f, target: m[2] }).toEqual({ f, target: 'GrowthTouchQuarantine' });
    }
  });

  it('the legacy backfill reads only the quarantine audit action, inserts with ON CONFLICT DO NOTHING and raises when the counts differ', () => {
    const sql = read(files()[0]!);
    const at = sql.indexOf('-- Backfill');
    expect(at).toBeGreaterThan(0);
    const backfill = sql.slice(at);
    expect(backfill).toContain(`INSERT INTO "GrowthTouchQuarantine" ("touchId", "quarantinedAt", "source")`);
    expect(backfill).toContain(`FROM "AuditLog" WHERE "action" = '${TOUCH_QUARANTINE_ACTION}' AND "resourceId" IS NOT NULL GROUP BY "resourceId"`);
    expect(backfill).toContain('ON CONFLICT ("touchId") DO NOTHING;');
    expect(backfill).toMatch(/IF v_audit <> v_markers THEN\s+RAISE EXCEPTION 'P12-26 backfill count check failed/);
    expect(stripBodies(sql.slice(0, at))).not.toMatch(/"AuditLog"/); // nothing above the marker reads the audit table
  });

  it('the split MARKETPLACE migration has no backfill: that database has no AuditLog table (the counted cut-over copy carries the rows)', () => {
    const t = read(files()[1]!);
    expect(t).not.toContain('-- Backfill');
    expect(stripBodies(t)).not.toMatch(/"AuditLog"/);
  });
});

describe('GrowthMaintenanceService passes the audit mode to the SQL functions', () => {
  const MODE = 'AUDIT_OUTBOX_MODE';
  let saved: string | undefined;
  beforeEach(() => { saved = process.env[MODE]; delete process.env[MODE]; });
  afterEach(() => { if (saved === undefined) delete process.env[MODE]; else process.env[MODE] = saved; });
  const sqlOf = (a: unknown[]) => (a[0] as TemplateStringsArray).join('?');
  const fake = () => {
    const calls: string[] = [];
    const raw = (where: string) => jest.fn(async (...a: unknown[]) => { calls.push(`${where}:${sqlOf(a)}`); return [{ r: { eventsDeleted: 0 } }]; });
    const tx = { $queryRaw: raw('tx'), $executeRaw: jest.fn(async (...a: unknown[]) => { calls.push(`tx:${sqlOf(a)}`); return 1; }) };
    const db = { $queryRaw: raw('root'), $executeRaw: jest.fn(), growthEvent: { deleteMany: jest.fn(async () => ({ count: 0 })) }, $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)) };
    return { db, tx, calls };
  };

  it('mode off (unset): exactly the old calls, no transaction and no setting (byte for byte the old path)', async () => {
    const { db, calls } = fake();
    const s = new GrowthMaintenanceService(db as never);
    await s.eraseSubject('sub_1'); await s.purgeExpired({ now: new Date('2026-12-01') });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(calls.map((c) => c.split('(')[0])).toEqual(['root:SELECT growth_erase_subject', 'root:SELECT growth_erase_rewards_engine', 'root:SELECT growth_erase_experiments', 'root:SELECT growth_erase_corporate', 'root:SELECT growth_erase_loyalty',
      'root:SELECT growth_purge_expired_v2', 'root:SELECT growth_purge_experiments', 'root:SELECT growth_purge_corporate', 'root:SELECT growth_purge_loyalty']);
  });

  it('mode outbox: the audited function runs in one transaction right after set_config(kx.audit_outbox_mode, outbox, local)', async () => {
    process.env[MODE] = 'outbox';
    const { db, calls } = fake();
    const s = new GrowthMaintenanceService(db as never);
    await s.eraseSubject('sub_1'); await s.purgeExpired({ now: new Date('2026-12-01') });
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    const set = "tx:SELECT set_config('kx.audit_outbox_mode', 'outbox', true)";
    expect(calls.filter((c) => c.startsWith('tx:'))).toEqual([set, expect.stringMatching(/^tx:SELECT growth_erase_subject\(/), set, expect.stringMatching(/^tx:SELECT growth_purge_expired_v2\(/)]);
    expect(calls.filter((c) => c.startsWith('root:')).map((c) => c.split('(')[0])).toEqual(['root:SELECT growth_erase_rewards_engine', 'root:SELECT growth_erase_experiments', 'root:SELECT growth_erase_corporate', 'root:SELECT growth_erase_loyalty', 'root:SELECT growth_purge_experiments', 'root:SELECT growth_purge_corporate', 'root:SELECT growth_purge_loyalty']);
  });

  it('an invalid mode value refuses before any SQL runs (a typo never leaves the audit write on the wrong path)', async () => {
    process.env[MODE] = 'maybe';
    const { db, calls } = fake();
    const s = new GrowthMaintenanceService(db as never);
    await expect(s.eraseSubject('sub_1')).rejects.toThrow(/AUDIT_OUTBOX_MODE must be "off" or "outbox"/);
    await expect(s.purgeExpired()).rejects.toThrow(/AUDIT_OUTBOX_MODE must be "off" or "outbox"/);
    expect(calls).toEqual([]);
  });
});
