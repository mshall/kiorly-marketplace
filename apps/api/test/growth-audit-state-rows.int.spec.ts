import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCtx, TestCtx } from './harness';

/**
 * P12-25 (AuditLog C0, first slice): the migration backfills the Marketplace-owned state rows from the existing audit events, idempotently, and never touches an audit row.
 * The backfill is the part of the legacy migration after its `-- Backfill` marker; it runs here against rows seeded the way the old code wrote them.
 */
describe('P12-25 backfill of the audit state rows', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const backfill = readFileSync(join(__dirname, '../prisma/migrations/20271231420000_p12_25_audit_state_rows/migration.sql'), 'utf8').split('-- Backfill')[1].replace(/^[^\n]*\n/, '').split(';').map((x) => x.trim()).filter(Boolean);
  const run = async () => { for (const st of backfill) await c.prisma.$executeRawUnsafe(st); };
  const caseRow = (id: string) => c.prisma.fraudCase.create({ data: { id, subjectHash: `h_${id}`, kind: 'REFERRAL' } });

  it('the backfill block holds three statements', () => { expect(backfill).toHaveLength(3); });

  const aud = (action: string, resource: string, resourceId: string, createdAt: Date, metadata: object = {}) => c.prisma.auditLog.create({ data: { actor: 'system:test', action, resource, resourceId, metadata, createdAt } });

  it('an existing marker is never overwritten; a re-run after new audit rows adds only the new keys; a non-numeric shortfall does not abort the backfill', async () => {
    await caseRow('fc_a'); await caseRow('fc_b');
    const t0 = new Date('2026-11-01T10:00:00Z'); const t1 = new Date('2026-12-01T10:00:00Z');
    await c.prisma.fraudCase.update({ where: { id: 'fc_a' }, data: { suspensionEndedAt: t0 } }); // written by the new code
    await c.prisma.loyaltyReverseMarker.create({ data: { accountId: 'acc_1', bookingId: 'bk_1', shortfallPoints: 2, createdAt: t0 } });
    await aud('growth.fraud.suspension_ended', 'FraudCase', 'fc_a', t1); await aud('growth.loyalty.reverse_shortfall', 'LoyaltyAccount', 'acc_1', t1, { bookingRef: 'bk_1', shortfallPoints: 9 });
    await aud('growth.loyalty.reverse_shortfall', 'LoyaltyAccount', 'acc_1', t1, { bookingRef: 'bk_bad', shortfallPoints: 'many' }); // bad value: row kept with 0, migration does not abort
    await aud('growth.loyalty.reverse_shortfall', 'LoyaltyAccount', 'acc_1', t1, { bookingRef: 'bk_big', shortfallPoints: 99999999999 }); // out of range: 0
    await run();
    expect((await c.prisma.fraudCase.findUniqueOrThrow({ where: { id: 'fc_a' } })).suspensionEndedAt?.toISOString()).toBe(t0.toISOString());
    expect(await c.prisma.loyaltyReverseMarker.findUniqueOrThrow({ where: { accountId_bookingId: { accountId: 'acc_1', bookingId: 'bk_1' } } })).toMatchObject({ shortfallPoints: 2 });
    expect(await c.prisma.loyaltyReverseMarker.findMany({ where: { bookingId: { in: ['bk_bad', 'bk_big'] } }, orderBy: { bookingId: 'asc' } })).toMatchObject([{ shortfallPoints: 0 }, { shortfallPoints: 0 }]);
    // old pods drained later: new audit rows without markers appear, the re-run picks up only those
    await aud('growth.fraud.sla_breached', 'FraudCase', 'fc_b', t1); await aud('growth.loyalty.reverse_shortfall', 'LoyaltyAccount', 'acc_2', t1, { bookingRef: 'bk_2', shortfallPoints: 4, reversedPoints: 6 }); // partially reversed: 6 taken, 4 short
    const before = await c.prisma.loyaltyReverseMarker.count(); await run();
    expect((await c.prisma.fraudCase.findUniqueOrThrow({ where: { id: 'fc_b' } })).slaBreachedAt?.toISOString()).toBe(t1.toISOString());
    expect(await c.prisma.loyaltyReverseMarker.count()).toBe(before + 1);
    expect(await c.prisma.loyaltyReverseMarker.findUniqueOrThrow({ where: { accountId_bookingId: { accountId: 'acc_2', bookingId: 'bk_2' } } })).toMatchObject({ shortfallPoints: 4 });
  });

  it('sets the case markers from the earliest audit event and the loyalty marker with the largest shortfall, twice in a row with the same result', async () => {
    await caseRow('fc_a'); await caseRow('fc_b'); await caseRow('fc_c');
    const t1 = new Date('2026-12-01T10:00:00Z'); const t2 = new Date('2026-12-02T10:00:00Z');
    await aud('growth.fraud.suspension_ended', 'FraudCase', 'fc_a', t2); await aud('growth.fraud.suspension_ended', 'FraudCase', 'fc_a', t1);
    await aud('growth.fraud.sla_breached', 'FraudCase', 'fc_b', t1);
    await aud('growth.loyalty.reverse_shortfall', 'LoyaltyAccount', 'acc_1', t1, { bookingRef: 'bk_1', shortfallPoints: 5 });
    await aud('growth.loyalty.reverse_shortfall', 'LoyaltyAccount', 'acc_1', t2, { bookingRef: 'bk_1', shortfallPoints: 7 });
    await aud('growth.loyalty.reverse_shortfall', 'LoyaltyAccount', 'acc_1', t2, { shortfallPoints: 3 }); // no bookingRef: skipped
    const before = await c.prisma.auditLog.count();
    await run(); await run();
    const a = await c.prisma.fraudCase.findUniqueOrThrow({ where: { id: 'fc_a' } }); const b = await c.prisma.fraudCase.findUniqueOrThrow({ where: { id: 'fc_b' } }); const k = await c.prisma.fraudCase.findUniqueOrThrow({ where: { id: 'fc_c' } });
    expect(a.suspensionEndedAt?.toISOString()).toBe(t1.toISOString()); expect(a.slaBreachedAt).toBeNull();
    expect(b.slaBreachedAt?.toISOString()).toBe(t1.toISOString()); expect(b.suspensionEndedAt).toBeNull();
    expect(k.suspensionEndedAt).toBeNull(); expect(k.slaBreachedAt).toBeNull();
    const m = await c.prisma.loyaltyReverseMarker.findMany(); expect(m).toHaveLength(1); expect(m[0]).toMatchObject({ accountId: 'acc_1', bookingId: 'bk_1', shortfallPoints: 7 });
    expect(await c.prisma.auditLog.count()).toBe(before); // no audit row is created, changed or deleted
  });
});
