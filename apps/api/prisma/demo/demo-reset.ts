/**
 * Q-535 / AH-C2 C10 slice S3f: demo reset through the PLATFORM-owned demo-data removal path.
 *
 * `seed-demo --reset` used to delete the demo rows with an inline raw SQL list in seed-demo.ts, including a raw SQL delete of
 * the kernel-owned PatientProfile table — the one TOOLING raw SQL site in the C10 identity-consent reach baseline.
 * PatientProfile is owned by PLATFORM, so the reset now calls the owner's published demo-data path instead:
 * `@kiorly/platform/common/demo-data` `removeDemoRows` deletes exactly the rows the seed registered in `"DemoMarker"`
 * (children before parents, one transaction, ledger purge GUC included). No SQL naming a kernel table is built or executed
 * by Marketplace tooling; the owner module owns the statement and the allow-list of tables.
 *
 * Marking stays where it was: the seed's final `markDemoRows(prisma, { extraSubs })` registers every row it creates.
 * A database seeded before `"DemoMarker"` existed needs the documented one-time `npm run demo-data:remove -- --mark` backfill.
 */
import { removeDemoRows, type SqlClient } from '@kiorly/platform/common/demo-data';
import { assertDemoSeedAllowed } from '@kiorly/platform/common/demo-seed-guard';

/** The transaction-capable slice of the Prisma client the reset needs (kept structural so tests can pass a fake). */
export type DemoResetClient = {
  $transaction<T>(fn: (tx: SqlClient) => Promise<T>, options?: { timeout?: number }): Promise<T>;
};

/** Rows deleted per table, as returned by the platform removal (children included under their table name). */
export type DemoResetResult = Record<string, number>;

/**
 * Remove the demo rows registered in `"DemoMarker"` using the PLATFORM-owned `removeDemoRows` implementation.
 * One transaction: a failure rolls the whole removal back. `timeout` matches the platform removal CLI (120 s).
 */
export async function resetDemoData(prisma: DemoResetClient): Promise<DemoResetResult> {
  // F1 (IR review 20261228T1613Z): own fail-closed guard before any transaction or SQL, so no caller can bypass main()'s check.
  assertDemoSeedAllowed('demo reset');
  return prisma.$transaction((tx) => removeDemoRows(tx), { timeout: 120_000 });
}
