import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO_TARGETS, type SqlClient } from '@kiorly/platform/common/demo-data';
import { resetDemoData, type DemoResetClient } from '../../prisma/demo/demo-reset';

/** Fake transaction-capable client: records SQL and checks that every statement runs inside the one transaction. */
function fakeClient() {
  const sql: string[] = [];
  let txCalls = 0;
  let inTx = false;
  let executedOutsideTx = 0;
  const tx: SqlClient = {
    async $executeRawUnsafe(s: string) { if (!inTx) executedOutsideTx++; sql.push(s); return 1; },
    async $queryRawUnsafe<T = unknown>(s: string): Promise<T> { if (!inTx) executedOutsideTx++; sql.push(s); return [] as unknown as T; },
  };
  const client: DemoResetClient = {
    async $transaction(fn, options) {
      txCalls++;
      expect(options?.timeout).toBe(120_000);
      inTx = true;
      try { return await fn(tx); } finally { inTx = false; }
    },
  };
  return { client, sql, stats: () => ({ txCalls, executedOutsideTx }) };
}

// The guard reads process.env; each case installs its own environment and the runner's environment is restored afterwards.
const ENV_KEYS = ['DEMO_SEED_ALLOWED', 'NODE_ENV', 'DATABASE_URL', 'KIORLY_ENV', 'ENV_TAG', 'ALLOW_PRODUCTION_DEMO_SEED', 'ALLOW_DEMO_SEED'] as const;
type EnvKey = (typeof ENV_KEYS)[number];
type TestEnv = Record<EnvKey, string | undefined>;
const ALLOWED_ENV: TestEnv = {
  DEMO_SEED_ALLOWED: 'true',
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://postgres:throwaway@127.0.0.1:55440/q535_unit?schema=public',
  KIORLY_ENV: undefined,
  ENV_TAG: undefined,
  ALLOW_PRODUCTION_DEMO_SEED: undefined,
  ALLOW_DEMO_SEED: undefined,
};
function applyEnv(env: TestEnv) {
  for (const k of ENV_KEYS) { const v = env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

describe('Q-535 / C10 S3f: demo reset through the PLATFORM demo-data removal path', () => {
  const savedEnv = new Map<EnvKey, string | undefined>();
  let logSpy: jest.SpyInstance;
  beforeAll(() => {
    for (const k of ENV_KEYS) savedEnv.set(k, process.env[k]);
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  beforeEach(() => applyEnv(ALLOWED_ENV));
  afterAll(() => {
    for (const k of ENV_KEYS) { const v = savedEnv.get(k); if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    logSpy.mockRestore();
  });

  it('runs the owner removeDemoRows inside ONE transaction and returns its per-table counts', async () => {
    const { client, sql, stats } = fakeClient();
    const result = await resetDemoData(client);
    expect(stats()).toEqual({ txCalls: 1, executedOutsideTx: 0 });
    expect(sql[0]).toBe("SELECT set_config('kiorly.ledger_demo_purge', 'on', true)");
    expect(result.PatientProfile).toBe(1);
    expect(result.LedgerTx).toBe(1);
    expect(sql.length).toBeGreaterThan(20);
  });

  it('F1/F2 negative: a LIVE-like environment throws before any transaction — zero $transaction calls and zero SQL', async () => {
    applyEnv({ ...ALLOWED_ENV, DEMO_SEED_ALLOWED: undefined, NODE_ENV: 'production', DATABASE_URL: 'postgresql://user:pass@db.example.com/q535' });
    const { client, sql, stats } = fakeClient();
    await expect(resetDemoData(client)).rejects.toThrow(/Refusing to run the demo seed/);
    expect(stats()).toEqual({ txCalls: 0, executedOutsideTx: 0 });
    expect(sql).toEqual([]);
  });

  it('F1/F2 negative: a declared production environment throws even when DEMO_SEED_ALLOWED=true — zero $transaction calls and zero SQL', async () => {
    applyEnv({ ...ALLOWED_ENV, KIORLY_ENV: 'production' });
    const { client, sql, stats } = fakeClient();
    await expect(resetDemoData(client)).rejects.toThrow(/production/);
    expect(stats()).toEqual({ txCalls: 0, executedOutsideTx: 0 });
    expect(sql).toEqual([]);
  });

  it('F1/F2 positive: the allowed local/dev environment passes the guard and performs the one transaction', async () => {
    applyEnv(ALLOWED_ENV);
    const { client, stats } = fakeClient();
    const result = await resetDemoData(client);
    expect(stats()).toEqual({ txCalls: 1, executedOutsideTx: 0 });
    expect(result.PatientProfile).toBe(1);
  });

  it('deletes PatientProfile only through DemoMarker rows (owner-built SQL), never by id or sub pattern', async () => {
    const { client, sql } = fakeClient();
    await resetDemoData(client);
    const deletes = sql.filter((s) => s.startsWith('DELETE FROM "PatientProfile"'));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('"id" IN (SELECT "rowId" FROM "DemoMarker"');
    expect(deletes[0]).toContain('"dataClass" = \'DEMO\'');
    expect(deletes[0]).toContain('"tableName" = \'PatientProfile\'');
    expect(deletes[0]).not.toMatch(/LIKE|starts_with|ANY\(|ILIKE/);
    // every table delete selects its rows through the DemoMarker table (or is the final marker cleanup)
    for (const s of sql.filter((x) => x.startsWith('DELETE FROM "'))) {
      if (s.startsWith('DELETE FROM "DemoMarker"')) continue;
      expect(s).toContain('"DemoMarker"');
    }
  });

  it('reset is removal-only: it never re-tags rows (no INSERT into DemoMarker)', async () => {
    const { client, sql } = fakeClient();
    await resetDemoData(client);
    expect(sql.some((s) => /^INSERT INTO "DemoMarker"/.test(s))).toBe(false);
  });

  it('a failing transaction rejects (the reset is not swallowed)', async () => {
    const client: DemoResetClient = { async $transaction() { throw new Error('boom'); } };
    await expect(resetDemoData(client)).rejects.toThrow('boom');
  });

  it('F4: the PLATFORM demo-data allow-list covers every table the old inline reset deleted (ConsentRecord deliberately excluded)', () => {
    const tables = DEMO_TARGETS.map((t) => t.table);
    for (const t of ['Refund', 'Payout', 'PaymentIntent', 'Review', 'TeleSession', 'BookingEvent', 'Message', 'MessageLog', 'WaitlistOffer', 'WaitlistEntry', 'BookingIntent', 'SharedRecord', 'RecordShareConsent', 'FollowUpReminder', 'PharmacyOrder', 'LabBooking', 'NurseLabRelay', 'SafetyAlert', 'SafetyAlertAction', 'FamilyShare', 'CarePlanBooking', 'BookingVisitAddress', 'PatientAddress', 'KiorlyPatientLink', 'Dependant', 'PatientProfile', 'LedgerEntry', 'LedgerTx']) {
      expect(tables).toContain(t);
    }
    // ConsentRecord is an append-only consent audit: the old DELETE was always refused by its immutability trigger, and the owner path deliberately never touches it.
    expect(tables).not.toContain('ConsentRecord');
  });

  it('seed-demo --reset calls resetDemoData (guarded helper) and Marketplace tooling no longer builds the PatientProfile raw SQL inline', () => {
    const dir = join(__dirname, '../../prisma/demo');
    const seed = readFileSync(join(dir, 'seed-demo.ts'), 'utf8');
    expect(seed).toContain("import { resetDemoData } from './demo-reset';");
    expect(seed).toMatch(/if \(RESET\) \{[\s\S]*?await resetDemoData\(prisma as never\)/);
    expect(seed).not.toContain('DELETE FROM "PatientProfile"');
    expect(seed).not.toContain('ledger_demo_purge');
    expect(seed).toContain('kiorly demo: reset demo rows');
    expect(seed).not.toContain('kiorely');
    const helper = readFileSync(join(dir, 'demo-reset.ts'), 'utf8');
    expect(helper).toContain("from '@kiorly/platform/common/demo-data'");
    expect(helper).toContain('removeDemoRows');
    expect(helper).toContain("assertDemoSeedAllowed('demo reset')");
    expect(helper).not.toMatch(/DELETE\s+FROM\s+"?PatientProfile/i);
  });
});
