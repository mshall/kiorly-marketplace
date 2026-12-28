import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SqlClient } from '@kiorly/platform/common/demo-data';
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

describe('Q-535 / C10 S3f: demo reset through the PLATFORM demo-data removal path', () => {
  it('runs the owner removeDemoRows inside ONE transaction and returns its per-table counts', async () => {
    const { client, sql, stats } = fakeClient();
    const result = await resetDemoData(client);
    expect(stats()).toEqual({ txCalls: 1, executedOutsideTx: 0 });
    expect(sql[0]).toBe("SELECT set_config('kiorly.ledger_demo_purge', 'on', true)");
    expect(result.PatientProfile).toBe(1);
    expect(result.LedgerTx).toBe(1);
    expect(sql.length).toBeGreaterThan(20);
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

  it('seed-demo --reset calls resetDemoData and Marketplace tooling no longer builds the PatientProfile raw SQL inline', () => {
    const dir = join(__dirname, '../../prisma/demo');
    const seed = readFileSync(join(dir, 'seed-demo.ts'), 'utf8');
    expect(seed).toContain("import { resetDemoData } from './demo-reset';");
    expect(seed).toMatch(/if \(RESET\) \{[\s\S]*?await resetDemoData\(prisma as never\)/);
    expect(seed).not.toContain('DELETE FROM "PatientProfile"');
    expect(seed).not.toContain('ledger_demo_purge');
    const helper = readFileSync(join(dir, 'demo-reset.ts'), 'utf8');
    expect(helper).toContain("from '@kiorly/platform/common/demo-data'");
    expect(helper).toContain('removeDemoRows');
    expect(helper).not.toMatch(/DELETE\s+FROM\s+"?PatientProfile/i);
  });
});
